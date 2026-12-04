import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { EventEmitter2 } from "@nestjs/event-emitter";
import { and, desc, eq, inArray, isNull, ne, sql, type SQL } from "drizzle-orm";
import { DATABASE_CONNECTION, type Database } from "@common/database/database.module";
import { FilesService } from "@common/files/files.service";
import { events, type Event } from "../entities/event.schema";
import { eventRegistrations } from "../entities/event-registration.schema";
import { organizations } from "@modules/organizations/entities/organization.schema";
import { OrganizationsService } from "@modules/organizations/services/organizations.service";
import { SpendingEntitiesService } from "@modules/organizations/services/spending-entities.service";
import {
  EVENT_APPROVED,
  EVENT_REJECTED,
  EVENT_RESULTS_PUBLISHED,
  EVENT_SUBMITTED,
  type EventModerationEventPayload,
  type EventRegistrationOutcome,
  type EventResultsPublishedPayload,
} from "@common/events/events.events";
import {
  AuthGroup,
  effectiveOrgId,
  GrantLevel,
  hasFullAccess,
  userHasGrant,
  type AuthenticatedUser,
} from "@common/auth/types";
import type { PaginatedResult } from "@common/dto/pagination.dto";
import { allocate } from "./allocation";
import { RegistrationsService } from "./registrations.service";
import { canDraftAppEvent, EventAccessService, mayAuthorAppEvents } from "./event-access.service";
import { EventProjectsService } from "./event-projects.service";
import { normalizeFormSchema } from "./form-schema";
import type {
  CreateEventDto,
  EventModerationQueryDto,
  EventQueryDto,
  UpdateEventDto,
} from "../dto/event.dto";

/** An event plus the derived figures the dashboard needs. */
export interface EventWithCounts extends Event {
  ownerOrgName: string | null;
  /** Active registrations (not cancelled). */
  registrationCount: number;
  /** Registrations currently CONFIRMED (meaningful once results are published). */
  confirmedCount: number;
}

const LIVE_EDIT = "Sans le droit Événements, tu ne peux modifier qu'un brouillon issu d'un projet.";

/** Editable moderation states — content is locked once APPROVED. */
const EDITABLE_STATUSES: Event["moderationStatus"][] = ["DRAFT", "REJECTED"];

/** Cover-image formats accepted by the upload endpoint. */
const ALLOWED_IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"];

/**
 * Owns the `events` table and the event lifecycle. Two orthogonal axes:
 *   - moderation (DRAFT → PENDING → APPROVED/REJECTED): the BDE content gate,
 *     mirroring the app-submissions pipeline.
 *   - publication (NOT_PUBLISHED → PUBLISHED): the owner-controlled shotgun
 *     results reveal, sealed-FCFS, never automatic.
 */
/** Event activity for one owning org, for the A&C overview. */
export interface EventOrgCounts {
  /** Approved events, all time. */
  total: number;
  /** Approved and still ahead of us. */
  upcoming: number;
  /** Awaiting BDE moderation. */
  pending: number;
  lastAt: string | null;
}

@Injectable()
export class EventsService {
  constructor(
    @Inject(DATABASE_CONNECTION) private readonly db: Database,
    private readonly orgs: OrganizationsService,
    private readonly spendingEntities: SpendingEntitiesService,
    private readonly emitter: EventEmitter2,
    private readonly files: FilesService,
    private readonly registrations: RegistrationsService,
    private readonly access: EventAccessService,
    private readonly projects: EventProjectsService,
  ) {}

  /** Validate + store a cover image, returning its public URL. */
  async uploadImage(file: Express.Multer.File): Promise<{ url: string }> {
    if (!file) throw new BadRequestException("Aucun fichier reçu.");
    if (!ALLOWED_IMAGE_TYPES.includes(file.mimetype)) {
      throw new BadRequestException("Format non supporté (PNG, JPEG, WEBP ou GIF).");
    }
    const stored = await this.files.saveFile("events", file, "image");
    return { url: `/api/events/images/${stored.filename}` };
  }

  // ── Organizer: authoring ─────────────────────────────────────────────────

  async create(dto: CreateEventDto, user: AuthenticatedUser): Promise<EventWithCounts> {
    const ownerOrgId = await this.ownerOrgForNewEvent(dto, user);
    const { mode, capacity } = this.normalizeMode(dto.registrationMode, dto.capacity);
    const [row] = await this.db
      .insert(events)
      .values({
        ownerOrgId,
        ownerPoleId: dto.ownerPoleId ?? null,
        title: dto.title,
        description: dto.description ?? null,
        location: dto.location ?? null,
        coverImageUrl: dto.coverImageUrl ?? null,
        startsAt: new Date(dto.startsAt),
        // No end specified ⇒ the event ends at its start instant.
        endsAt: dto.endsAt ? new Date(dto.endsAt) : new Date(dto.startsAt),
        registrationMode: mode,
        capacity,
        opensAt: dto.opensAt ? new Date(dto.opensAt) : null,
        closesAt: dto.closesAt ? new Date(dto.closesAt) : null,
        cotisantsOnly: dto.cotisantsOnly ?? false,
        showWaitlistRank: dto.showWaitlistRank ?? false,
        alsoPostToFeed: dto.alsoPostToFeed ?? false,
        formSchema: normalizeFormSchema(dto.formSchema),
        projectId: dto.projectId ?? null,
        createdBy: user.sub,
      })
      .returning();
    return this.withCounts(row);
  }

  /**
   * An app event drafted from a project belongs to the BDE, whoever drafts it;
   * without a project, creating one takes the `events` WRITE grant (or an A&C
   * account, pinned to its own org) exactly as before GENERAL-161.
   */
  private async ownerOrgForNewEvent(dto: CreateEventDto, user: AuthenticatedUser): Promise<string> {
    if (!dto.projectId) {
      if (!mayAuthorAppEvents(user)) {
        throw new ForbiddenException(
          "Sans le droit Événements, crée l'événement depuis un projet du BDE.",
        );
      }
      return this.resolveOwnerOrg(user, dto.ownerOrgId);
    }
    if (user.group === AuthGroup.AC_ACCOUNT) {
      throw new ForbiddenException("Un compte A&C ne peut pas rattacher un événement à un projet.");
    }
    const bdeOrgId = await this.projects.bdeOrgIdForNewAppEvent(dto.projectId);
    if (dto.ownerOrgId && dto.ownerOrgId !== bdeOrgId) {
      throw new BadRequestException("Un événement issu d'un projet appartient au BDE.");
    }
    return bdeOrgId;
  }

  async update(id: string, dto: UpdateEventDto, user: AuthenticatedUser): Promise<EventWithCounts> {
    const existing = await this.requireOwn(id, user);
    const mayAuthor = mayAuthorAppEvents(user);
    if (!mayAuthor && !canDraftAppEvent(user, existing)) throw new ForbiddenException(LIVE_EDIT);
    // GENERAL-110: no moderation lock. It kept a live event in sync with what the
    // BDE approved, and with no review there is nothing to stay in sync with. To
    // bring review back, refuse here when !hasFullAccess(user) and the status is
    // not in EDITABLE_STATUSES.
    const patch: Partial<typeof events.$inferInsert> = { updatedAt: new Date() };
    if (dto.title !== undefined) patch.title = dto.title;
    if (dto.description !== undefined) patch.description = dto.description || null;
    if (dto.location !== undefined) patch.location = dto.location || null;
    if (dto.coverImageUrl !== undefined) patch.coverImageUrl = dto.coverImageUrl || null;
    if (dto.startsAt !== undefined) patch.startsAt = new Date(dto.startsAt);
    if (dto.endsAt !== undefined) patch.endsAt = dto.endsAt ? new Date(dto.endsAt) : null;
    if (dto.registrationMode !== undefined || dto.capacity !== undefined) {
      const { mode, capacity } = this.normalizeMode(
        dto.registrationMode ?? existing.registrationMode,
        dto.capacity ?? existing.capacity ?? undefined,
      );
      patch.registrationMode = mode;
      patch.capacity = capacity;
    }
    if (dto.opensAt !== undefined) patch.opensAt = dto.opensAt ? new Date(dto.opensAt) : null;
    if (dto.closesAt !== undefined) patch.closesAt = dto.closesAt ? new Date(dto.closesAt) : null;
    if (dto.ownerPoleId !== undefined) patch.ownerPoleId = dto.ownerPoleId || null;
    if (dto.cotisantsOnly !== undefined) patch.cotisantsOnly = dto.cotisantsOnly;
    if (dto.showWaitlistRank !== undefined) patch.showWaitlistRank = dto.showWaitlistRank;
    if (dto.alsoPostToFeed !== undefined) patch.alsoPostToFeed = dto.alsoPostToFeed;
    if (dto.formSchema !== undefined) patch.formSchema = normalizeFormSchema(dto.formSchema);

    // A capacity raised on a published shotgun (a full-access correction) frees
    // spots, which go to the waitlist like any other freed spot.
    const { result: row } = await this.registrations.withWaitlistRefill(
      id,
      user,
      async (tx, locked) => {
        // Again on the locked row: a publish landing since the read above must not
        // leave a member without the grant editing an event students can now see.
        if (!mayAuthor && !canDraftAppEvent(user, locked)) throw new ForbiddenException(LIVE_EDIT);
        const [row] = await tx.update(events).set(patch).where(eq(events.id, id)).returning();
        return { result: row, history: null };
      },
    );
    return this.withCounts(row);
  }

  /**
   * Put an event live with no BDE review (GENERAL-110): what `approve` does, from
   * any state but APPROVED, so a row left PENDING from before goes live too.
   */
  async publish(id: string, user: AuthenticatedUser): Promise<Event> {
    const existing = await this.requireOwn(id, user);
    if (existing.moderationStatus === "APPROVED") return existing; // idempotent
    return this.markApproved(existing, user);
  }

  /**
   * Submit for BDE validation (DRAFT|REJECTED → PENDING). Unrouted since
   * GENERAL-110, which points POST :id/submit at `publish`; kept, with the
   * moderation queue, for when review comes back.
   */
  async submit(id: string, user: AuthenticatedUser): Promise<Event> {
    const existing = await this.requireOwn(id, user);
    if (existing.moderationStatus === "PENDING") return existing; // idempotent
    if (!EDITABLE_STATUSES.includes(existing.moderationStatus)) {
      throw new BadRequestException("Seuls les brouillons peuvent être soumis à validation.");
    }
    const now = new Date();
    const [row] = await this.db
      .update(events)
      .set({ moderationStatus: "PENDING", submittedBy: user.sub, submittedAt: now, updatedAt: now })
      .where(eq(events.id, id))
      .returning();
    await this.emitModeration(EVENT_SUBMITTED, row, user.sub);
    return row;
  }

  /** Pull a pending event back to draft (PENDING → DRAFT). */
  async withdraw(id: string, user: AuthenticatedUser): Promise<Event> {
    const existing = await this.requireOwn(id, user);
    if (existing.moderationStatus !== "PENDING") {
      throw new BadRequestException("Aucune validation en attente à retirer.");
    }
    const [row] = await this.db
      .update(events)
      .set({ moderationStatus: "DRAFT", submittedAt: null, updatedAt: new Date() })
      .where(eq(events.id, id))
      .returning();
    return row;
  }

  /**
   * Soft-delete an event, which is the only way one leaves the mobile app: an
   * approved event never returns to DRAFT, and `listVisible` filters on
   * `deleted_at`. The two blocks stop an owner from destroying a live roster or
   * a sealed result by accident; BDI and the bureau full-access tier bypass
   * them (same trust as `update`) because a cancelled event with 40 inscrits
   * has to be removable without a DB write.
   */
  async archive(id: string, user: AuthenticatedUser): Promise<void> {
    const existing = await this.requireOwn(id, user);
    if (!hasFullAccess(user)) {
      if (existing.publicationStatus === "PUBLISHED") {
        throw new BadRequestException(
          "Un événement dont les résultats sont publiés ne peut pas être supprimé.",
        );
      }
      const [active] = await this.db
        .select({ count: sql<number>`count(*)::int` })
        .from(eventRegistrations)
        .where(
          and(
            eq(eventRegistrations.eventId, id),
            ne(eventRegistrations.status, "CANCELLED"),
            isNull(eventRegistrations.deletedAt),
          ),
        );
      if ((active?.count ?? 0) > 0) {
        throw new BadRequestException(
          "Des étudiants sont inscrits à cet événement, demande au BDE de le supprimer.",
        );
      }
    }
    await this.db
      .update(events)
      .set({ deletedAt: new Date(), updatedAt: new Date() })
      .where(eq(events.id, id));
  }

  /** Close registration early (owner sets the window's end to now). */
  async closeRegistration(id: string, user: AuthenticatedUser): Promise<Event> {
    const existing = await this.requireOwn(id, user);
    const [row] = await this.db
      .update(events)
      .set({ closesAt: new Date(), updatedAt: new Date() })
      .where(eq(events.id, id))
      .returning();
    return row ?? existing;
  }

  /** Reopen registration the owner closed (clears the close instant). */
  async reopenRegistration(id: string, user: AuthenticatedUser): Promise<Event> {
    const existing = await this.requireOwn(id, user);
    if (existing.opensAt === null) {
      throw new BadRequestException("Cet événement n'a pas d'inscriptions.");
    }
    if (existing.publicationStatus === "PUBLISHED") {
      throw new BadRequestException(
        "Les résultats sont publiés, les inscriptions ne peuvent pas rouvrir.",
      );
    }
    const [row] = await this.db
      .update(events)
      .set({ closesAt: null, updatedAt: new Date() })
      .where(eq(events.id, id))
      .returning();
    return row ?? existing;
  }

  // ── Organizer: reads ─────────────────────────────────────────────────────

  async listMine(
    query: EventQueryDto,
    user: AuthenticatedUser,
  ): Promise<PaginatedResult<EventWithCounts>> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 50;
    const conditions: SQL[] = [isNull(events.deletedAt)];
    if (user.group === AuthGroup.AC_ACCOUNT) {
      conditions.push(eq(events.ownerOrgId, this.resolveOwnerOrg(user)));
    } else if (!userHasGrant(user, "events", GrantLevel.READ)) {
      // A pôle member without the grant sees their own pôles' events, nothing else.
      const poles = await this.access.myPoleIds(user);
      if (poles.length === 0) return { data: [], total: 0, page, limit, totalPages: 1 };
      conditions.push(inArray(events.ownerPoleId, poles));
    } else if (query.ownerOrgId) {
      conditions.push(eq(events.ownerOrgId, query.ownerOrgId));
    }
    if (query.moderationStatus) {
      conditions.push(eq(events.moderationStatus, query.moderationStatus));
    }
    return this.paginate(and(...conditions), page, limit);
  }

  /**
   * The BDE's own events that have not ended yet, drafts included: the picker
   * of the inventory reservation form (GENERAL-148), where material is booked
   * while an event is still being prepared. Titles and dates only.
   */
  async listUpcomingBdeEvents(
    limit = 100,
  ): Promise<{ id: string; title: string; startsAt: Date; endsAt: Date | null }[]> {
    return this.db
      .select({
        id: events.id,
        title: events.title,
        startsAt: events.startsAt,
        endsAt: events.endsAt,
      })
      .from(events)
      .innerJoin(organizations, eq(organizations.id, events.ownerOrgId))
      .where(
        and(
          isNull(events.deletedAt),
          eq(organizations.type, "UMBRELLA"),
          sql`coalesce(${events.endsAt}, ${events.startsAt}) >= now()`,
        ),
      )
      .orderBy(events.startsAt)
      .limit(limit);
  }

  /** Event activity per owning org, batched: one grouped query for any org count. */
  async countsByOwnerOrg(orgIds: string[]): Promise<Map<string, EventOrgCounts>> {
    const map = new Map<string, EventOrgCounts>();
    if (orgIds.length === 0) return map;
    const rows = await this.db
      .select({
        orgId: events.ownerOrgId,
        approved: sql<number>`count(*) filter (where ${events.moderationStatus} = 'APPROVED')::int`,
        upcoming: sql<number>`count(*) filter (
          where ${events.moderationStatus} = 'APPROVED' and ${events.startsAt} > now()
        )::int`,
        pending: sql<number>`count(*) filter (where ${events.moderationStatus} = 'PENDING')::int`,
        lastAt: sql<Date | null>`max(${events.createdAt})`,
      })
      .from(events)
      .where(and(isNull(events.deletedAt), inArray(events.ownerOrgId, orgIds)))
      .groupBy(events.ownerOrgId);
    for (const row of rows) {
      map.set(row.orgId, {
        total: row.approved,
        upcoming: row.upcoming,
        pending: row.pending,
        lastAt: row.lastAt ? new Date(row.lastAt).toISOString() : null,
      });
    }
    return map;
  }

  /**
   * One event for the dashboard detail page. `canManageRoster` is the server's
   * answer to "may this viewer edit the shotgun list", which turns on the pôle
   * the client cannot see. A hint for the UI; the routes re-check it.
   */
  async findOwn(
    id: string,
    user: AuthenticatedUser,
  ): Promise<EventWithCounts & { canManageRoster: boolean }> {
    const row = await this.requireOwn(id, user);
    // A draft from a project is open to every BDE member (GENERAL-161). Its
    // registrations are not: those routes keep `assertCanView`.
    if (!canDraftAppEvent(user, row)) await this.access.assertCanView(user, row);
    const [withCounts, canManageRoster] = await Promise.all([
      this.withCounts(row),
      this.access.canManageRoster(user, row),
    ]);
    return { ...withCounts, canManageRoster };
  }

  // ── BDE moderation ───────────────────────────────────────────────────────

  async listForModeration(
    query: EventModerationQueryDto,
  ): Promise<PaginatedResult<EventWithCounts>> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 50;
    const conditions: SQL[] = [isNull(events.deletedAt)];
    if (query.status) conditions.push(eq(events.moderationStatus, query.status));
    return this.paginate(and(...conditions), page, limit);
  }

  async findForModeration(id: string): Promise<EventWithCounts> {
    const [row] = await this.db
      .select()
      .from(events)
      .where(and(eq(events.id, id), isNull(events.deletedAt)))
      .limit(1);
    if (!row) throw new NotFoundException(`Événement ${id} introuvable`);
    return this.withCounts(row);
  }

  /** Approve a pending event — it becomes visible to students; link a treasury entity. */
  async approve(id: string, user: AuthenticatedUser): Promise<Event> {
    return this.markApproved(await this.requirePending(id), user);
  }

  /** The one way an event goes live: link its treasury entity, then fan out
   *  (push and in-app to subscribers, the feed cross-post). */
  private async markApproved(event: Event, user: AuthenticatedUser): Promise<Event> {
    const now = new Date();
    const spendingEntityId =
      event.spendingEntityId ??
      (await this.spendingEntities.createEventEntity(
        event.ownerOrgId,
        event.title,
        event.ownerPoleId,
        user.sub,
        event.id,
      ));
    const [row] = await this.db
      .update(events)
      .set({
        moderationStatus: "APPROVED",
        reviewedBy: user.sub,
        reviewedAt: now,
        rejectionReason: null,
        spendingEntityId,
        updatedAt: now,
      })
      .where(eq(events.id, event.id))
      .returning();
    await this.emitModeration(EVENT_APPROVED, row, user.sub);
    return row;
  }

  /** Reject a pending event with a reason — the owner can fix it and resubmit. */
  async reject(id: string, user: AuthenticatedUser, reason: string): Promise<Event> {
    await this.requirePending(id);
    const now = new Date();
    const [row] = await this.db
      .update(events)
      .set({
        moderationStatus: "REJECTED",
        reviewedBy: user.sub,
        reviewedAt: now,
        rejectionReason: reason,
        updatedAt: now,
      })
      .where(eq(events.id, id))
      .returning();
    await this.emitModeration(EVENT_REJECTED, row, user.sub, reason);
    return row;
  }

  // ── Shotgun results publication (owner-controlled, sealed FCFS) ───────────
  // Publishing is once only. From then on the waitlist moves on its own: see
  // `RegistrationsService.promoteFromWaitlist`.

  async publishResults(id: string, user: AuthenticatedUser): Promise<EventWithCounts> {
    const ev = await this.requireOwn(id, user);
    if (ev.registrationMode !== "SHOTGUN" || ev.capacity === null) {
      throw new BadRequestException("Seuls les shotguns ont des résultats à publier.");
    }
    if (ev.moderationStatus !== "APPROVED") {
      throw new BadRequestException("L'événement doit être validé avant de publier les résultats.");
    }
    if (ev.publicationStatus === "PUBLISHED") {
      throw new BadRequestException("Les résultats ont déjà été publiés.");
    }
    const capacity = ev.capacity;
    const now = new Date();
    const split = await this.db.transaction(async (tx) => {
      // Event row first, like every other allocation writer
      // (`RegistrationsService.withWaitlistRefill`), so a cancellation landing
      // mid-publish waits instead of deadlocking on the registration rows.
      await tx.select({ id: events.id }).from(events).where(eq(events.id, id)).for("update");
      const regs = await tx
        .select({
          id: eventRegistrations.id,
          registeredAt: eventRegistrations.registeredAt,
          status: eventRegistrations.status,
        })
        .from(eventRegistrations)
        .where(and(eq(eventRegistrations.eventId, id), isNull(eventRegistrations.deletedAt)));
      const { confirmed, waitlisted } = allocate(regs, capacity);
      if (confirmed.length > 0) {
        await tx
          .update(eventRegistrations)
          .set({ status: "CONFIRMED", decidedAt: now, updatedAt: now })
          .where(inArray(eventRegistrations.id, confirmed));
      }
      if (waitlisted.length > 0) {
        await tx
          .update(eventRegistrations)
          .set({ status: "WAITLISTED", decidedAt: now, updatedAt: now })
          .where(inArray(eventRegistrations.id, waitlisted));
      }
      await tx
        .update(events)
        .set({
          publicationStatus: "PUBLISHED",
          publishedBy: user.sub,
          publishedAt: now,
          updatedAt: now,
        })
        .where(eq(events.id, id));
      return { confirmed: confirmed.length, waitlisted: waitlisted.length };
    });

    await this.registrations.recordHistory(user, id, { kind: "PUBLISHED", ...split });
    await this.emitResults(ev);
    return this.findOwn(id, user);
  }

  // ── Helpers ──────────────────────────────────────────────────────────────

  /**
   * Resolve the owning org. AC accounts always use their own org. BDI/staff use
   * the org they're impersonating ("agir en tant que" — the A&C space flow), and
   * otherwise must pass `ownerOrgId` explicitly.
   */
  private resolveOwnerOrg(user: AuthenticatedUser, dtoOwnerOrgId?: string): string {
    const own = effectiveOrgId(user);
    if (user.group === AuthGroup.AC_ACCOUNT) {
      if (!own) {
        throw new ForbiddenException("Votre compte de service n'a pas d'organisation associée.");
      }
      return own;
    }
    if (own) return own; // BDI/staff impersonating an org
    if (!dtoOwnerOrgId) {
      throw new BadRequestException("ownerOrgId est requis pour créer un événement.");
    }
    return dtoOwnerOrgId;
  }

  /** OPEN ⇒ no capacity; SHOTGUN ⇒ a positive capacity is mandatory. */
  private normalizeMode(
    mode: Event["registrationMode"],
    capacity: number | null | undefined,
  ): { mode: Event["registrationMode"]; capacity: number | null } {
    if (mode === "SHOTGUN") {
      if (capacity === null || capacity === undefined || capacity < 1) {
        throw new BadRequestException("Un shotgun doit avoir un nombre de places (≥ 1).");
      }
      return { mode, capacity };
    }
    return { mode: "OPEN", capacity: null };
  }

  /** Fetch an event and assert the caller owns it (AC accounts are scoped). */
  private async requireOwn(id: string, user: AuthenticatedUser): Promise<Event> {
    const [row] = await this.db
      .select()
      .from(events)
      .where(and(eq(events.id, id), isNull(events.deletedAt)))
      .limit(1);
    if (!row) throw new NotFoundException(`Événement ${id} introuvable`);
    if (user.group === AuthGroup.AC_ACCOUNT && row.ownerOrgId !== effectiveOrgId(user)) {
      throw new ForbiddenException("Un compte A&C ne peut gérer que ses propres événements.");
    }
    return row;
  }

  private async requirePending(id: string): Promise<Event> {
    const [row] = await this.db
      .select()
      .from(events)
      .where(and(eq(events.id, id), isNull(events.deletedAt)))
      .limit(1);
    if (!row) throw new NotFoundException(`Événement ${id} introuvable`);
    if (row.moderationStatus !== "PENDING") {
      throw new BadRequestException("Seuls les événements en attente peuvent être validés.");
    }
    return row;
  }

  private async paginate(
    where: SQL | undefined,
    page: number,
    limit: number,
  ): Promise<PaginatedResult<EventWithCounts>> {
    const [rows, totalRows] = await Promise.all([
      this.db
        .select({ event: events, ownerOrgName: organizations.name })
        .from(events)
        .leftJoin(organizations, eq(organizations.id, events.ownerOrgId))
        .where(where)
        .orderBy(desc(events.startsAt))
        .limit(limit)
        .offset((page - 1) * limit),
      this.db
        .select({ count: sql<number>`count(*)::int` })
        .from(events)
        .where(where),
    ]);
    const counts = await this.registrationCounts(rows.map((r) => r.event.id));
    const total = totalRows[0]?.count ?? 0;
    return {
      data: rows.map((r) => ({
        ...r.event,
        ownerOrgName: r.ownerOrgName,
        registrationCount: counts.get(r.event.id)?.active ?? 0,
        confirmedCount: counts.get(r.event.id)?.confirmed ?? 0,
      })),
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit) || 1,
    };
  }

  private async withCounts(event: Event): Promise<EventWithCounts> {
    const [org, counts] = await Promise.all([
      this.orgs.findById(event.ownerOrgId).catch(() => null),
      this.registrationCounts([event.id]),
    ]);
    return {
      ...event,
      ownerOrgName: org?.name ?? null,
      registrationCount: counts.get(event.id)?.active ?? 0,
      confirmedCount: counts.get(event.id)?.confirmed ?? 0,
    };
  }

  /** Active (non-cancelled) and confirmed registration counts per event id. */
  private async registrationCounts(
    eventIds: string[],
  ): Promise<Map<string, { active: number; confirmed: number }>> {
    const result = new Map<string, { active: number; confirmed: number }>();
    if (eventIds.length === 0) return result;
    const rows = await this.db
      .select({
        eventId: eventRegistrations.eventId,
        active: sql<number>`count(*) filter (where ${eventRegistrations.status} <> 'CANCELLED')::int`,
        confirmed: sql<number>`count(*) filter (where ${eventRegistrations.status} = 'CONFIRMED')::int`,
      })
      .from(eventRegistrations)
      .where(
        and(inArray(eventRegistrations.eventId, eventIds), isNull(eventRegistrations.deletedAt)),
      )
      .groupBy(eventRegistrations.eventId);
    for (const r of rows) {
      result.set(r.eventId, { active: r.active, confirmed: r.confirmed });
    }
    return result;
  }

  private async emitModeration(
    eventName: string,
    event: Event,
    actorUserId: string,
    rejectionReason?: string,
  ): Promise<void> {
    const org = await this.orgs.findById(event.ownerOrgId).catch(() => null);
    const payload: EventModerationEventPayload = {
      eventId: event.id,
      eventTitle: event.title,
      ownerOrgId: event.ownerOrgId,
      ownerOrgName: org?.name ?? null,
      actorUserId,
      rejectionReason: rejectionReason ?? null,
      alsoPostToFeed: event.alsoPostToFeed,
      coverImageUrl: event.coverImageUrl,
    };
    this.emitter.emit(eventName, payload);
  }

  private async emitResults(event: Event): Promise<void> {
    const finalRegs = await this.db
      .select({ studentId: eventRegistrations.studentId, status: eventRegistrations.status })
      .from(eventRegistrations)
      .where(
        and(
          eq(eventRegistrations.eventId, event.id),
          isNull(eventRegistrations.deletedAt),
          inArray(eventRegistrations.status, ["CONFIRMED", "WAITLISTED", "REJECTED"]),
        ),
      );
    const payload: EventResultsPublishedPayload = {
      eventId: event.id,
      eventTitle: event.title,
      perStudent: finalRegs.map((r) => ({
        studentId: r.studentId,
        outcome: r.status as EventRegistrationOutcome,
      })),
    };
    this.emitter.emit(EVENT_RESULTS_PUBLISHED, payload);
  }
}
