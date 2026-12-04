import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { EventEmitter2 } from "@nestjs/event-emitter";
import { and, desc, eq, inArray, isNull, sql, type SQL } from "drizzle-orm";
import { DATABASE_CONNECTION, type Database } from "@common/database/database.module";
import {
  appSubmissions,
  type AcProfilePayload,
  type AppSubmission,
  type AppSubmissionPayload,
} from "../entities/app-submission.schema";
import { organizations } from "@modules/organizations/entities/organization.schema";
import { OrganizationsService } from "@modules/organizations/services/organizations.service";
import { FilesService } from "@common/files/files.service";
import {
  APPLICATION_SUBMISSION_APPROVED,
  APPLICATION_SUBMISSION_REJECTED,
  APPLICATION_SUBMISSION_SUBMITTED,
  type AppSubmissionEventPayload,
} from "@common/events/application.events";
import type {
  AppSubmissionKind,
  AppSubmissionStatus,
  SubmissionQueryDto,
} from "../dto/app-submission.dto";
import { AuthGroup, effectiveOrgId, type AuthenticatedUser } from "@common/auth/types";
import type { PaginatedResult } from "@common/dto/pagination.dto";

const AC_PROFILE = "AC_PROFILE" as const;
const AC_DETAIL = "AC_DETAIL" as const;
const OPEN_STATUSES: AppSubmissionStatus[] = ["DRAFT", "PENDING"];

/** One section (card or detail) of an A&C fiche, in the dashboard editor. */
export interface SectionState {
  /** Live (approved) content shown on the app, if any. */
  live: AppSubmissionPayload | null;
  /** The current working submission (DRAFT or PENDING), if any. */
  working: AppSubmission | null;
  /** The most recent rejection, so the A&C can see why and resubmit. */
  lastRejection: { reason: string | null; reviewedAt: Date | null } | null;
}

/** Both sections of an A&C fiche: the list card + the detail page. */
export interface FicheState {
  card: SectionState;
  detail: SectionState;
}

export type SubmissionWithOrg = AppSubmission & { orgName: string | null };

/** One A&C's app-profile status for the BDI "Fiches appli" admin view. */
export interface AcProfileAdminRow {
  orgId: string;
  name: string;
  slug: string;
  type: "CLUB" | "ASSOCIATION";
  live: AcProfilePayload | null;
  openStatus: "DRAFT" | "PENDING" | null;
}

/** Per-section fiche state for the A&C overview: visible in the app, and/or awaiting review. */
export interface FicheSectionSummary {
  live: boolean;
  open: "DRAFT" | "PENDING" | null;
}

/** Both fiche sections for one org, plus when it last asked for a review. */
export interface FicheSummary {
  card: FicheSectionSummary;
  detail: FicheSectionSummary;
  lastSubmittedAt: string | null;
}

/**
 * Generic app-content moderation pipeline. A&Cs author an AC_PROFILE (save draft
 * → submit); the BDE validates (approve/reject). The latest APPROVED submission
 * per (kind, org) is the live content the directory serves.
 */
@Injectable()
export class AppSubmissionsService {
  constructor(
    @Inject(DATABASE_CONNECTION) private readonly db: Database,
    private readonly orgs: OrganizationsService,
    private readonly events: EventEmitter2,
    private readonly files: FilesService,
  ) {}

  // ── A&C authoring (card = AC_PROFILE, detail = AC_DETAIL) ───────────────────

  /** The single open (DRAFT|PENDING) submission for (kind, org), if any. */
  private async findOpen(orgId: string, kind: AppSubmissionKind): Promise<AppSubmission | null> {
    const [row] = await this.db
      .select()
      .from(appSubmissions)
      .where(
        and(
          eq(appSubmissions.kind, kind),
          eq(appSubmissions.orgId, orgId),
          inArray(appSubmissions.status, OPEN_STATUSES),
          isNull(appSubmissions.deletedAt),
        ),
      )
      .limit(1);
    return row ?? null;
  }

  /** Create or update the working draft for a fiche section (without submitting). */
  async saveDraft(
    orgId: string,
    kind: AppSubmissionKind,
    payload: AppSubmissionPayload,
    userId: string,
  ): Promise<AppSubmission> {
    const open = await this.findOpen(orgId, kind);
    if (open) {
      if (open.status === "PENDING") {
        throw new BadRequestException(
          "Une version est en cours de validation. Retire-la d'abord pour la modifier.",
        );
      }
      const [row] = await this.db
        .update(appSubmissions)
        .set({ payload, submittedBy: userId, updatedAt: new Date() })
        .where(eq(appSubmissions.id, open.id))
        .returning();
      return row;
    }
    const [row] = await this.db
      .insert(appSubmissions)
      .values({ kind, orgId, status: "DRAFT", payload, submittedBy: userId })
      .returning();
    return row;
  }

  /**
   * Put a section's working draft live with no BDE review (GENERAL-110). Writes
   * what an approval writes, and emits nothing: the approval event's only
   * listener tells the org about something it just did itself.
   */
  async publish(orgId: string, kind: AppSubmissionKind, userId: string): Promise<AppSubmission> {
    const open = await this.findOpen(orgId, kind);
    if (!open) throw new BadRequestException("Aucun brouillon à publier.");
    return this.markApproved(open.id, userId);
  }

  /**
   * Submit a section's working draft for BDE validation (DRAFT → PENDING).
   * Unrouted since GENERAL-110, which points POST :section/submit at `publish`;
   * kept, with the review queue, for when review comes back.
   */
  async submit(orgId: string, kind: AppSubmissionKind, userId: string): Promise<AppSubmission> {
    const open = await this.findOpen(orgId, kind);
    if (!open) throw new BadRequestException("Aucun brouillon à soumettre.");
    if (open.status === "PENDING") return open; // idempotent
    const [row] = await this.db
      .update(appSubmissions)
      .set({
        status: "PENDING",
        submittedBy: userId,
        submittedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(appSubmissions.id, open.id))
      .returning();
    await this.emit(APPLICATION_SUBMISSION_SUBMITTED, row, userId);
    return row;
  }

  /** Pull a section's pending submission back to draft (PENDING → DRAFT). */
  async withdraw(orgId: string, kind: AppSubmissionKind): Promise<AppSubmission> {
    const open = await this.findOpen(orgId, kind);
    if (!open || open.status !== "PENDING") {
      throw new BadRequestException("Aucune version en attente de validation à retirer.");
    }
    const [row] = await this.db
      .update(appSubmissions)
      .set({ status: "DRAFT", submittedAt: null, updatedAt: new Date() })
      .where(eq(appSubmissions.id, open.id))
      .returning();
    return row;
  }

  /** Store an uploaded image (logo or carousel) and return its relative public
   *  URL — the A&C references it in the draft payload, validated by the BDE. */
  async uploadAcImage(file: Express.Multer.File): Promise<{ url: string }> {
    if (!file) throw new BadRequestException("Aucun fichier reçu.");
    const allowed = ["image/png", "image/jpeg", "image/webp", "image/gif"];
    if (!allowed.includes(file.mimetype)) {
      throw new BadRequestException("Format non supporté (PNG, JPEG, WEBP ou GIF).");
    }
    const stored = await this.files.saveFile("ac-logos", file, "image");
    return { url: `/api/application/ac-logos/${stored.filename}` };
  }

  /** Live + working + last-rejection for one fiche section. */
  async getSectionState(orgId: string, kind: AppSubmissionKind): Promise<SectionState> {
    const [open, approvedRows, rejectedRows] = await Promise.all([
      this.findOpen(orgId, kind),
      this.db
        .select()
        .from(appSubmissions)
        .where(
          and(
            eq(appSubmissions.kind, kind),
            eq(appSubmissions.orgId, orgId),
            eq(appSubmissions.status, "APPROVED"),
            isNull(appSubmissions.deletedAt),
          ),
        )
        .orderBy(desc(appSubmissions.publishedAt))
        .limit(1),
      this.db
        .select()
        .from(appSubmissions)
        .where(
          and(
            eq(appSubmissions.kind, kind),
            eq(appSubmissions.orgId, orgId),
            eq(appSubmissions.status, "REJECTED"),
          ),
        )
        .orderBy(desc(appSubmissions.reviewedAt))
        .limit(1),
    ]);
    const approved = approvedRows[0];
    const rejected = rejectedRows[0];
    // A rejection a later version has replaced is history, not the section's
    // status. Without this an org refused once kept the banner for good.
    const rejectionStands =
      rejected && (rejected.reviewedAt?.getTime() ?? 0) > (approved?.publishedAt?.getTime() ?? 0);
    return {
      live: approved ? approved.payload : null,
      working: open,
      lastRejection: rejectionStands
        ? { reason: rejected.rejectionReason, reviewedAt: rejected.reviewedAt }
        : null,
    };
  }

  /** Both sections (card + detail) of an org's fiche, for the dashboard editor. */
  async getFicheState(orgId: string): Promise<FicheState> {
    const [card, detail] = await Promise.all([
      this.getSectionState(orgId, "AC_PROFILE"),
      this.getSectionState(orgId, "AC_DETAIL"),
    ]);
    return { card, detail };
  }

  // ── BDE review ─────────────────────────────────────────────────────────────

  async list(
    query: SubmissionQueryDto,
    user: AuthenticatedUser,
  ): Promise<PaginatedResult<SubmissionWithOrg>> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 50;
    const conditions: SQL[] = [isNull(appSubmissions.deletedAt)];
    if (query.kind) conditions.push(eq(appSubmissions.kind, query.kind));
    if (query.status) conditions.push(eq(appSubmissions.status, query.status));
    // Defensive: an A&C account only ever sees its own org's submissions.
    if (user.group === AuthGroup.AC_ACCOUNT) {
      const own = effectiveOrgId(user);
      if (!own)
        throw new ForbiddenException("Votre compte de service n'a pas d'organisation associée");
      conditions.push(eq(appSubmissions.orgId, own));
    } else if (query.orgId) {
      conditions.push(eq(appSubmissions.orgId, query.orgId));
    }
    const where = and(...conditions);

    const [rows, totalRows] = await Promise.all([
      this.db
        .select({ submission: appSubmissions, orgName: organizations.name })
        .from(appSubmissions)
        .leftJoin(organizations, eq(organizations.id, appSubmissions.orgId))
        .where(where)
        .orderBy(desc(appSubmissions.submittedAt), desc(appSubmissions.createdAt))
        .limit(limit)
        .offset((page - 1) * limit),
      this.db
        .select({ count: sql<number>`count(*)::int` })
        .from(appSubmissions)
        .where(where),
    ]);
    const total = totalRows[0]?.count ?? 0;
    return {
      data: rows.map((r) => ({ ...r.submission, orgName: r.orgName })),
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit) || 1,
    };
  }

  async findById(id: string, user: AuthenticatedUser): Promise<SubmissionWithOrg> {
    const [row] = await this.db
      .select({ submission: appSubmissions, orgName: organizations.name })
      .from(appSubmissions)
      .leftJoin(organizations, eq(organizations.id, appSubmissions.orgId))
      .where(and(eq(appSubmissions.id, id), isNull(appSubmissions.deletedAt)))
      .limit(1);
    if (!row) throw new NotFoundException(`Soumission ${id} introuvable`);
    if (user.group === AuthGroup.AC_ACCOUNT && row.submission.orgId !== effectiveOrgId(user)) {
      throw new ForbiddenException("Un compte A&C ne peut consulter que ses propres soumissions");
    }
    return { ...row.submission, orgName: row.orgName };
  }

  /** Approve a pending submission — it becomes the live content. */
  async approve(id: string, user: AuthenticatedUser): Promise<AppSubmission> {
    await this.requirePending(id);
    const row = await this.markApproved(id, user.sub);
    await this.emit(APPLICATION_SUBMISSION_APPROVED, row, user.sub);
    return row;
  }

  private async markApproved(id: string, userId: string): Promise<AppSubmission> {
    const now = new Date();
    const [row] = await this.db
      .update(appSubmissions)
      .set({
        status: "APPROVED",
        reviewedBy: userId,
        reviewedAt: now,
        publishedAt: now,
        rejectionReason: null,
        updatedAt: now,
      })
      .where(eq(appSubmissions.id, id))
      .returning();
    return row;
  }

  /** Reject a pending submission with a reason; last-approved stays live. */
  async reject(id: string, user: AuthenticatedUser, reason: string): Promise<AppSubmission> {
    await this.requirePending(id);
    const now = new Date();
    const [row] = await this.db
      .update(appSubmissions)
      .set({
        status: "REJECTED",
        reviewedBy: user.sub,
        reviewedAt: now,
        rejectionReason: reason,
        updatedAt: now,
      })
      .where(eq(appSubmissions.id, id))
      .returning();
    await this.emit(APPLICATION_SUBMISSION_REJECTED, row, user.sub, reason);
    return row;
  }

  private async requirePending(id: string): Promise<AppSubmission> {
    const [row] = await this.db
      .select()
      .from(appSubmissions)
      .where(and(eq(appSubmissions.id, id), isNull(appSubmissions.deletedAt)))
      .limit(1);
    if (!row) throw new NotFoundException(`Soumission ${id} introuvable`);
    if (row.status !== "PENDING") {
      throw new BadRequestException("Seules les soumissions en attente peuvent être validées.");
    }
    return row;
  }

  // ── Live content (directory) ───────────────────────────────────────────────

  /**
   * Latest APPROVED payload for one (org, kind), or null. Powers the public A&C
   * detail endpoint, which serves a single org's live card + detail content.
   */
  async getLiveSection(
    orgId: string,
    kind: AppSubmissionKind,
  ): Promise<AppSubmissionPayload | null> {
    const [row] = await this.db
      .select({ payload: appSubmissions.payload })
      .from(appSubmissions)
      .where(
        and(
          eq(appSubmissions.kind, kind),
          eq(appSubmissions.orgId, orgId),
          eq(appSubmissions.status, "APPROVED"),
          isNull(appSubmissions.deletedAt),
        ),
      )
      .orderBy(desc(appSubmissions.publishedAt))
      .limit(1);
    return row?.payload ?? null;
  }

  /** Latest APPROVED AC_PROFILE payload per org, among the given orgIds. */
  async getLiveAcProfiles(orgIds: string[]): Promise<Map<string, AcProfilePayload>> {
    const live = await this.getLiveSections(orgIds, AC_PROFILE);
    // Safe narrow: getLiveSections filters by the requested kind.
    return new Map([...live].map(([orgId, row]) => [orgId, row.payload as AcProfilePayload]));
  }

  /**
   * Latest APPROVED row of one section kind per org, among the given orgIds,
   * with when it went live. DRAFT, PENDING and REJECTED rows never come back.
   */
  async getLiveSections(
    orgIds: string[],
    kind: AppSubmissionKind,
  ): Promise<Map<string, { payload: AppSubmissionPayload; publishedAt: Date | null }>> {
    const result = new Map<string, { payload: AppSubmissionPayload; publishedAt: Date | null }>();
    if (orgIds.length === 0) return result;
    const rows = await this.db
      .select({
        orgId: appSubmissions.orgId,
        payload: appSubmissions.payload,
        publishedAt: appSubmissions.publishedAt,
      })
      .from(appSubmissions)
      .where(
        and(
          eq(appSubmissions.kind, kind),
          eq(appSubmissions.status, "APPROVED"),
          inArray(appSubmissions.orgId, orgIds),
          isNull(appSubmissions.deletedAt),
        ),
      )
      .orderBy(desc(appSubmissions.publishedAt));
    for (const row of rows) {
      if (row.orgId && !result.has(row.orgId))
        result.set(row.orgId, { payload: row.payload, publishedAt: row.publishedAt });
    }
    return result;
  }

  /**
   * Fiche state per org for both sections, batched — two queries regardless of
   * how many orgs are asked for.
   *
   * `live` and `open` are returned separately rather than collapsed into one
   * status because they answer different questions: `live` is "is this club
   * visible in the app" (complétude), `open === "PENDING"` is "does the BDE owe
   * this club a review" (à traiter). A club can be both at once, and a single
   * enum would have to pick one and lose the other.
   */
  async ficheSummaryForOrgs(orgIds: string[]): Promise<Map<string, FicheSummary>> {
    const result = new Map<string, FicheSummary>();
    if (orgIds.length === 0) return result;

    const blank = (): FicheSummary => ({
      card: { live: false, open: null },
      detail: { live: false, open: null },
      lastSubmittedAt: null,
    });
    const entry = (orgId: string): FicheSummary => {
      const existing = result.get(orgId);
      if (existing) return existing;
      const fresh = blank();
      result.set(orgId, fresh);
      return fresh;
    };
    const sectionOf = (kind: string): keyof Pick<FicheSummary, "card" | "detail"> =>
      kind === AC_DETAIL ? "detail" : "card";

    const kinds = [AC_PROFILE, AC_DETAIL];

    const liveRows = await this.db
      .select({ orgId: appSubmissions.orgId, kind: appSubmissions.kind })
      .from(appSubmissions)
      .where(
        and(
          inArray(appSubmissions.kind, kinds),
          eq(appSubmissions.status, "APPROVED"),
          inArray(appSubmissions.orgId, orgIds),
          isNull(appSubmissions.deletedAt),
        ),
      );
    for (const row of liveRows) {
      if (!row.orgId) continue;
      entry(row.orgId)[sectionOf(row.kind)].live = true;
    }

    const openRows = await this.db
      .select({
        orgId: appSubmissions.orgId,
        kind: appSubmissions.kind,
        status: appSubmissions.status,
        submittedAt: appSubmissions.submittedAt,
      })
      .from(appSubmissions)
      .where(
        and(
          inArray(appSubmissions.kind, kinds),
          inArray(appSubmissions.status, OPEN_STATUSES),
          inArray(appSubmissions.orgId, orgIds),
          isNull(appSubmissions.deletedAt),
        ),
      );
    for (const row of openRows) {
      if (!row.orgId) continue;
      const target = entry(row.orgId);
      const section = target[sectionOf(row.kind)];
      // PENDING outranks DRAFT: a draft is the club's business, a pending
      // submission is the BDE's.
      if (section.open !== "PENDING") section.open = row.status as "DRAFT" | "PENDING";
      if (row.status === "PENDING" && row.submittedAt) {
        const iso = row.submittedAt.toISOString();
        if (!target.lastSubmittedAt || iso > target.lastSubmittedAt) target.lastSubmittedAt = iso;
      }
    }

    return result;
  }

  // ── BDI admin (manage any A&C's profile directly) ───────────────────────────

  /** All A&Cs with their app-profile status, for the BDI "Fiches appli" view. */
  async listAcProfilesAdmin(): Promise<AcProfileAdminRow[]> {
    const base = await this.orgs.listAcDirectory();
    const orgIds = base.map((o) => o.id);
    const live = await this.getLiveAcProfiles(orgIds);
    const openRows =
      orgIds.length === 0
        ? []
        : await this.db
            .select({ orgId: appSubmissions.orgId, status: appSubmissions.status })
            .from(appSubmissions)
            .where(
              and(
                eq(appSubmissions.kind, AC_PROFILE),
                inArray(appSubmissions.status, OPEN_STATUSES),
                inArray(appSubmissions.orgId, orgIds),
                isNull(appSubmissions.deletedAt),
              ),
            );
    const openMap = new Map(openRows.map((r) => [r.orgId, r.status]));
    return base.map((o) => ({
      orgId: o.id,
      name: o.name,
      slug: o.slug,
      type: o.type,
      live: live.get(o.id) ?? null,
      openStatus: (openMap.get(o.id) as "DRAFT" | "PENDING" | undefined) ?? null,
    }));
  }

  /**
   * BDI directly sets (publishes) an A&C's profile — inserts an already-APPROVED
   * submission that becomes the live content immediately. BDI is the content
   * authority, so this bypasses the draft→submit→approve flow. Any pending A&C
   * edit is left untouched (still in the review queue).
   */
  async adminSetFiche(
    orgId: string,
    kind: AppSubmissionKind,
    payload: AppSubmissionPayload,
    userId: string,
  ): Promise<AppSubmission> {
    const org = await this.orgs.findById(orgId).catch(() => null);
    if (!org || (org.type !== "CLUB" && org.type !== "ASSOCIATION")) {
      throw new BadRequestException("Organisation A&C introuvable.");
    }
    const now = new Date();
    const [row] = await this.db
      .insert(appSubmissions)
      .values({
        kind,
        orgId,
        status: "APPROVED",
        payload,
        submittedBy: userId,
        submittedAt: now,
        reviewedBy: userId,
        reviewedAt: now,
        publishedAt: now,
      })
      .returning();
    return row;
  }

  // ── events ─────────────────────────────────────────────────────────────────

  private async emit(
    event: string,
    submission: AppSubmission,
    actorUserId: string,
    rejectionReason?: string,
  ): Promise<void> {
    let orgName: string | null = null;
    if (submission.orgId) {
      const org = await this.orgs.findById(submission.orgId).catch(() => null);
      orgName = org?.name ?? null;
    }
    const payload: AppSubmissionEventPayload = {
      submissionId: submission.id,
      kind: submission.kind,
      orgId: submission.orgId,
      orgName,
      actorUserId,
      rejectionReason: rejectionReason ?? null,
    };
    this.events.emit(event, payload);
  }
}
