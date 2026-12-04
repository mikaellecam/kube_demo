import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { EventEmitter2 } from "@nestjs/event-emitter";
import { and, asc, desc, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import { DATABASE_CONNECTION, type Database } from "@common/database/database.module";
import { events, type Event, type EventFormSchema } from "../entities/event.schema";
import {
  eventRegistrations,
  type EventAnswers,
  type EventRegistrationStatus,
} from "../entities/event-registration.schema";
import { organizations } from "@modules/organizations/entities/organization.schema";
import { students } from "@modules/students/entities/student.schema";
import { StudentsService } from "@modules/students/services/students.service";
import { CotisantsService } from "@modules/cotisants/services/cotisants.service";
import {
  AuthGroup,
  effectiveOrgId,
  GrantLevel,
  hasFullAccess,
  userHasGrant,
  type AuthenticatedUser,
} from "@common/auth/types";
import type { RegisterEventDto, SwapRegistrationDto } from "../dto/event.dto";
import { AnswersValidationError, validateAnswers } from "./form-schema";
import { promote } from "./allocation";
import { EventAccessService } from "./event-access.service";
import {
  SHOTGUN_HISTORY_ENTITY,
  type ShotgunChange,
  type ShotgunHistoryEntry,
  type StudentRef,
} from "./shotgun-history";
import { AuditService } from "@common/audit/audit.service";
import { EVENT_SPOT_GRANTED, type EventSpotGrantedPayload } from "@common/events/events.events";

/** Lifecycle state surfaced to students (computed, never stored). */
export type EventDerivedState =
  | "informational"
  | "not-yet-open"
  | "open"
  | "closed-pending"
  | "finished"
  | "finished:positif"
  | "finished:liste-attente"
  | "finished:negatif";

/** Public, student-safe view of an event — never leaks a sealed shotgun's roster. */
export interface PublicEvent {
  id: string;
  title: string;
  description: string | null;
  location: string | null;
  coverImageUrl: string | null;
  startsAt: Date;
  endsAt: Date | null;
  registrationMode: Event["registrationMode"];
  capacity: number | null;
  opensAt: Date | null;
  closesAt: Date | null;
  ownerOrgId: string;
  ownerOrgName: string | null;
  /** Owning org type — drives the card colour (UMBRELLA = BDE/gold, CLUB/ASSOCIATION = A&C/purple). */
  ownerOrgType: string | null;
  derivedState: EventDerivedState;
  /** The caller's own registration status, or null if not registered. */
  myRegistrationStatus: string | null;
  /** Open events: active count; published shotguns: confirmed count; sealed/info: null. */
  participantCount: number | null;
  /** Custom registration questionnaire (empty form ⇒ one-tap registration). */
  formSchema: EventFormSchema;
  /** Only students with a current cotisation may register. */
  cotisantsOnly: boolean;
  /**
   * The caller's 1-based place on the waitlist. Null unless they are WAITLISTED
   * and the organiser turned on `showWaitlistRank`.
   */
  waitlistPosition: number | null;
}

export interface MyRegistration {
  registrationId: string;
  status: string;
  registeredAt: Date;
  event: PublicEvent;
}

/** Door verdict for the member-card event scanner. */
export type EventEligibilityVerdict =
  | "ALLOWED"
  | "WAITLISTED"
  | "REJECTED"
  | "CANCELLED"
  | "NOT_REGISTERED"
  | "RESULTS_NOT_PUBLISHED"
  | "NO_REGISTRATION"
  | "EVENT_NOT_FOUND";

export interface EventEligibility {
  verdict: EventEligibilityVerdict;
  /** Raw registration status, or null when there is no registration row. */
  status: string | null;
  /** Whether a shotgun's results are sealed-published (false for OPEN/info). */
  resultsPublished: boolean;
  /** Info flag: the event is cotisants-only and the student isn't a cotisant. */
  cotisantsOnlyUnmet: boolean;
}

/** Owner view of one registration, with the provisional sealed-FCFS outcome. */
export interface OwnerRegistrationRow {
  id: string;
  studentId: string;
  studentName: string;
  schoolEmail: string | null;
  promotion: string | null;
  status: string;
  registeredAt: Date;
  /** When the student cancelled their own registration (null unless CANCELLED). */
  cancelledAt: Date | null;
  /** What the student would get if results were published now (or the sealed result). */
  provisionalOutcome: "CONFIRMED" | "WAITLISTED" | "REJECTED" | "REGISTERED" | "CANCELLED";
  /** The student's answers to the event's custom questionnaire, or null. */
  answers: EventAnswers | null;
}

interface Counts {
  active: number;
  confirmed: number;
}

/** Who `promoteFromWaitlist` moved from the waitlist to a spot. */
export interface WaitlistPromotion {
  eventId: string;
  eventTitle: string;
  students: StudentRef[];
  registrationIds: string[];
}

/** What a `withWaitlistRefill` change returns: its result, and its history line. */
interface RosterChange<T> {
  result: T;
  history: ShotgunChange | null;
}

/**
 * The student-facing window: an event shows until a day past its end (its start
 * when no end was set), then drops off on its own. Nothing else ages an event
 * out, since APPROVED is terminal and the app applies no date filter, so
 * without this the billetterie listed every event ever run.
 */
const NOT_LONG_PAST = sql`coalesce(${events.endsAt}, ${events.startsAt}) > now() - interval '1 day'`;

/**
 * Owns `event_registrations`. Student-facing register/cancel/list, plus the
 * organizer's roster view with the provisional FCFS split. Allocation itself is
 * sealed and only finalised by `EventsService.publishResults`; after that,
 * `promoteFromWaitlist` hands every freed spot to the head of the waitlist.
 */
@Injectable()
export class RegistrationsService {
  constructor(
    @Inject(DATABASE_CONNECTION) private readonly db: Database,
    private readonly studentsService: StudentsService,
    private readonly cotisants: CotisantsService,
    private readonly emitter: EventEmitter2,
    private readonly access: EventAccessService,
    private readonly audit: AuditService,
  ) {}

  // ── Student-facing ───────────────────────────────────────────────────────

  async listVisible(user: AuthenticatedUser): Promise<PublicEvent[]> {
    const studentId = await this.studentsService.findIdByAuthUser(user.sub);
    const rows = await this.db
      .select({ event: events, ownerOrgName: organizations.name, ownerOrgType: organizations.type })
      .from(events)
      .leftJoin(organizations, eq(organizations.id, events.ownerOrgId))
      .where(and(eq(events.moderationStatus, "APPROVED"), isNull(events.deletedAt), NOT_LONG_PAST))
      .orderBy(asc(events.startsAt));
    const ids = rows.map((r) => r.event.id);
    const [mine, counts] = await Promise.all([
      this.myStatusMap(studentId, ids),
      this.activeCounts(ids),
    ]);
    const positions = await this.waitlistPositions(
      studentId,
      rows.map((r) => r.event).filter((e) => mine.get(e.id) === "WAITLISTED"),
    );
    const now = new Date();
    return rows.map((r) =>
      this.toPublic(
        r.event,
        r.ownerOrgName,
        r.ownerOrgType,
        mine.get(r.event.id) ?? null,
        counts.get(r.event.id),
        now,
        positions.get(r.event.id) ?? null,
      ),
    );
  }

  async findVisible(id: string, user: AuthenticatedUser): Promise<PublicEvent> {
    const [row] = await this.db
      .select({ event: events, ownerOrgName: organizations.name, ownerOrgType: organizations.type })
      .from(events)
      .leftJoin(organizations, eq(organizations.id, events.ownerOrgId))
      .where(
        and(eq(events.id, id), eq(events.moderationStatus, "APPROVED"), isNull(events.deletedAt)),
      )
      .limit(1);
    if (!row) throw new NotFoundException("Événement introuvable.");
    const studentId = await this.studentsService.findIdByAuthUser(user.sub);
    const [mine, counts] = await Promise.all([
      this.myStatusMap(studentId, [id]),
      this.activeCounts([id]),
    ]);
    const positions = await this.waitlistPositions(
      studentId,
      mine.get(id) === "WAITLISTED" ? [row.event] : [],
    );
    return this.toPublic(
      row.event,
      row.ownerOrgName,
      row.ownerOrgType,
      mine.get(id) ?? null,
      counts.get(id),
      new Date(),
      positions.get(id) ?? null,
    );
  }

  async register(
    eventId: string,
    user: AuthenticatedUser,
    dto: RegisterEventDto,
  ): Promise<{ id: string; status: string; registeredAt: Date }> {
    const studentId = await this.requireStudent(user);
    const event = await this.loadApproved(eventId);
    this.assertRegistrationOpen(event);
    // Same school-year cotisation the member card shows. The flag cannot change
    // once students can register (edits lock at APPROVED), so no registration
    // predates it.
    if (event.cotisantsOnly && !(await this.cotisants.cardStatus(studentId)).isCotisant) {
      throw new ForbiddenException({
        code: "COTISANTS_ONLY",
        message: "Cet événement est réservé aux cotisant·e·s du BDE.",
      });
    }
    let answers: EventAnswers | null;
    try {
      answers = validateAnswers(event.formSchema, dto.answers);
    } catch (err) {
      if (err instanceof AnswersValidationError) throw new BadRequestException(err.message);
      throw err;
    }
    // Second half of the exclusion fix: a CANCELLED row no longer blocks a fresh
    // insert (the unique index is partial), so re-registering would otherwise
    // resurrect a student the organiser had excluded and then cancelled — or one
    // excluded before a legitimate cancellation. Carry the exclusion forward
    // rather than trusting the current row's state.
    const [excluded] = await this.db
      .select({ id: eventRegistrations.id })
      .from(eventRegistrations)
      .where(
        and(
          eq(eventRegistrations.eventId, eventId),
          eq(eventRegistrations.studentId, studentId),
          eq(eventRegistrations.status, "REJECTED"),
          isNull(eventRegistrations.deletedAt),
        ),
      )
      .limit(1);
    if (excluded) {
      throw new ForbiddenException({
        code: "REGISTRATION_EXCLUDED",
        message:
          "Ton inscription a été retirée par l'organisateur·rice. Contacte-le·la directement.",
      });
    }
    try {
      const [row] = await this.db
        .insert(eventRegistrations)
        .values({ eventId, studentId, status: "REGISTERED", answers })
        .returning();
      return { id: row.id, status: row.status, registeredAt: row.registeredAt };
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw new ConflictException("Tu es déjà inscrit·e à cet événement.");
      }
      throw err;
    }
  }

  async cancel(eventId: string, user: AuthenticatedUser): Promise<{ ok: true }> {
    const studentId = await this.requireStudent(user);
    const [reg] = await this.db
      .select()
      .from(eventRegistrations)
      .where(
        and(
          eq(eventRegistrations.eventId, eventId),
          eq(eventRegistrations.studentId, studentId),
          ne(eventRegistrations.status, "CANCELLED"),
          isNull(eventRegistrations.deletedAt),
        ),
      )
      .limit(1);
    if (!reg) throw new NotFoundException("Aucune inscription active à annuler.");
    // An organiser's exclusion must not be launderable by the excluded student.
    // `adjust()` records an exclusion as REJECTED, and the row satisfied the
    // `ne(status, "CANCELLED")` filter above — so cancelling turned REJECTED into
    // CANCELLED, and because the unique index is partial on
    // `status <> 'CANCELLED'`, a fresh REGISTERED row could then be inserted.
    // The student re-entered the allocation pool (at the back of the FCFS queue,
    // but back in), and the organiser's roster showed it as a voluntary
    // withdrawal rather than an exclusion they needed to re-apply.
    if (reg.status === "REJECTED") {
      throw new ForbiddenException({
        code: "REGISTRATION_EXCLUDED",
        message:
          "Ton inscription a été retirée par l'organisateur·rice. Contacte-le·la directement.",
      });
    }
    // Once results are published a cancelled CONFIRMED frees a spot, which goes
    // to the head of the waitlist in the same transaction. Re-registering stays
    // closed (`assertRegistrationOpen`), so this cannot be used to jump the queue.
    await this.withWaitlistRefill(eventId, user, async (tx, event) => {
      await tx
        .update(eventRegistrations)
        .set({ status: "CANCELLED", cancelledAt: new Date(), updatedAt: new Date() })
        .where(eq(eventRegistrations.id, reg.id));
      // Before publication the organiser's "Désinscrit·e·s" tab already says it.
      const published = event.publicationStatus === "PUBLISHED";
      return {
        result: undefined,
        history: published
          ? { kind: "CANCELLED", student: await this.studentRef(studentId) }
          : null,
      };
    });
    return { ok: true };
  }

  async listMine(user: AuthenticatedUser): Promise<MyRegistration[]> {
    const studentId = await this.studentsService.findIdByAuthUser(user.sub);
    if (!studentId) return [];
    const rows = await this.db
      .select({
        reg: eventRegistrations,
        event: events,
        ownerOrgName: organizations.name,
        ownerOrgType: organizations.type,
      })
      .from(eventRegistrations)
      .innerJoin(events, eq(events.id, eventRegistrations.eventId))
      .leftJoin(organizations, eq(organizations.id, events.ownerOrgId))
      .where(
        and(
          eq(eventRegistrations.studentId, studentId),
          ne(eventRegistrations.status, "CANCELLED"),
          isNull(eventRegistrations.deletedAt),
          isNull(events.deletedAt),
          NOT_LONG_PAST,
        ),
      )
      .orderBy(asc(events.startsAt));
    const [counts, positions] = await Promise.all([
      this.activeCounts(rows.map((r) => r.event.id)),
      this.waitlistPositions(
        studentId,
        rows.filter((r) => r.reg.status === "WAITLISTED").map((r) => r.event),
      ),
    ]);
    const now = new Date();
    return rows.map((r) => ({
      registrationId: r.reg.id,
      status: r.reg.status,
      registeredAt: r.reg.registeredAt,
      event: this.toPublic(
        r.event,
        r.ownerOrgName,
        r.ownerOrgType,
        r.reg.status,
        counts.get(r.event.id),
        now,
        positions.get(r.event.id) ?? null,
      ),
    }));
  }

  // ── Organizer-facing ─────────────────────────────────────────────────────

  async listForEvent(eventId: string, user: AuthenticatedUser): Promise<OwnerRegistrationRow[]> {
    const event = await this.loadEvent(eventId);
    await this.access.assertCanView(user, event);
    const rows = await this.db
      .select({
        reg: eventRegistrations,
        firstName: students.firstName,
        lastName: students.lastName,
        schoolEmail: students.schoolEmail,
        promotion: students.promotion,
      })
      .from(eventRegistrations)
      .innerJoin(students, eq(students.id, eventRegistrations.studentId))
      .where(and(eq(eventRegistrations.eventId, eventId), isNull(eventRegistrations.deletedAt)))
      .orderBy(asc(eventRegistrations.registeredAt), asc(eventRegistrations.id));

    // Cancel then re-register inserts a fresh row each time, so a student can own
    // several. Only their latest is their state: listing every row counted a
    // re-registered student as both registered and withdrawn, and a twice-withdrawn
    // one twice.
    const latest = new Map(rows.map((r) => [r.reg.studentId, r]));

    const published = event.publicationStatus === "PUBLISHED";
    const capacity = event.capacity;
    let rank = 0; // position among non-rejected, non-cancelled (shotgun preview only)
    return rows
      .filter((r) => latest.get(r.reg.studentId) === r)
      .map((r) => {
        let provisional: OwnerRegistrationRow["provisionalOutcome"];
        if (r.reg.status === "CANCELLED") {
          provisional = "CANCELLED";
        } else if (published) {
          provisional = r.reg.status as OwnerRegistrationRow["provisionalOutcome"];
        } else if (r.reg.status === "REJECTED") {
          provisional = "REJECTED";
        } else if (event.registrationMode === "OPEN") {
          provisional = "REGISTERED";
        } else {
          provisional = capacity !== null && rank < capacity ? "CONFIRMED" : "WAITLISTED";
          rank++;
        }
        return {
          id: r.reg.id,
          studentId: r.reg.studentId,
          studentName: `${r.firstName} ${r.lastName}`.trim(),
          schoolEmail: r.schoolEmail,
          promotion: r.promotion,
          status: r.reg.status,
          registeredAt: r.reg.registeredAt,
          cancelledAt: r.reg.cancelledAt ?? null,
          provisionalOutcome: provisional,
          answers: r.reg.answers ?? null,
        };
      });
  }

  /**
   * Exclude a registration (REJECTED) or take an exclusion back. Before
   * publication that only reshapes the provisional split. After it, an
   * exclusion may free a spot and a re-included student rejoins the waitlist at
   * their original FCFS place, so both end with a waitlist refill.
   */
  async adjust(
    eventId: string,
    regId: string,
    exclude: boolean,
    user: AuthenticatedUser,
  ): Promise<{ id: string; status: string }> {
    await this.access.assertCanManageRoster(user, await this.loadEvent(eventId));
    const [reg] = await this.db
      .select()
      .from(eventRegistrations)
      .where(
        and(
          eq(eventRegistrations.id, regId),
          eq(eventRegistrations.eventId, eventId),
          isNull(eventRegistrations.deletedAt),
        ),
      )
      .limit(1);
    if (!reg) throw new NotFoundException("Inscription introuvable.");
    if (reg.status === "CANCELLED") {
      throw new BadRequestException("Cette inscription a été annulée par l'étudiant·e.");
    }
    // Re-including is only meaningful for an exclusion. After publication it
    // would otherwise demote a CONFIRMED student to the waitlist.
    if (!exclude && reg.status !== "REJECTED") return { id: regId, status: reg.status };
    const student = await this.studentRef(reg.studentId);
    const { result: status, promotion } = await this.withWaitlistRefill(
      eventId,
      user,
      async (tx, event) => {
        const published = event.publicationStatus === "PUBLISHED";
        const status = exclude ? "REJECTED" : published ? "WAITLISTED" : "REGISTERED";
        await tx
          .update(eventRegistrations)
          .set({ status, updatedAt: new Date() })
          .where(eq(eventRegistrations.id, regId));
        const history: ShotgunChange = exclude
          ? { kind: "EXCLUDED", student }
          : { kind: "REINSTATED", student, status };
        return { result: status, history };
      },
    );
    // A re-included student may have taken a free spot straight away.
    const promoted = promotion?.registrationIds.includes(regId) ?? false;
    return { id: regId, status: promoted ? "CONFIRMED" : status };
  }

  /**
   * Give a confirmed student's spot to someone the organiser picks: a waitlisted
   * or excluded registrant, or a student who never signed up. The one swapped
   * out is excluded, and can be re-included onto the waitlist afterwards. One
   * out, one in, so nobody else moves. Published shotguns only: before that the
   * split is provisional and FCFS decides it.
   */
  async swap(
    eventId: string,
    dto: SwapRegistrationDto,
    user: AuthenticatedUser,
  ): Promise<{ ok: true }> {
    const event = await this.loadEvent(eventId);
    await this.access.assertCanManageRoster(user, event);
    if (event.registrationMode !== "SHOTGUN" || event.publicationStatus !== "PUBLISHED") {
      throw new BadRequestException("Les places s'échangent une fois les résultats publiés.");
    }
    const incoming = await this.studentRef(dto.inStudentId);
    if (event.cotisantsOnly && !(await this.cotisants.cardStatus(dto.inStudentId)).isCotisant) {
      throw new ForbiddenException({
        code: "COTISANTS_ONLY",
        message: `${incoming.name} n'est pas cotisant·e, et cet événement leur est réservé.`,
      });
    }
    await this.withWaitlistRefill(eventId, user, async (tx) => {
      const [out] = await tx
        .select()
        .from(eventRegistrations)
        .where(
          and(
            eq(eventRegistrations.id, dto.outRegistrationId),
            eq(eventRegistrations.eventId, eventId),
            isNull(eventRegistrations.deletedAt),
          ),
        )
        .limit(1);
      if (!out) throw new NotFoundException("Inscription introuvable.");
      if (out.status !== "CONFIRMED") {
        throw new BadRequestException("Seule une place confirmée peut être échangée.");
      }
      if (out.studentId === dto.inStudentId) {
        throw new BadRequestException("Choisis une autre personne que celle qui a la place.");
      }
      const [current] = await tx
        .select()
        .from(eventRegistrations)
        .where(
          and(
            eq(eventRegistrations.eventId, eventId),
            eq(eventRegistrations.studentId, dto.inStudentId),
            ne(eventRegistrations.status, "CANCELLED"),
            isNull(eventRegistrations.deletedAt),
          ),
        )
        .limit(1);
      if (current?.status === "CONFIRMED") {
        throw new BadRequestException(`${incoming.name} a déjà une place.`);
      }
      const now = new Date();
      await tx
        .update(eventRegistrations)
        .set({ status: "REJECTED", decidedAt: now, updatedAt: now })
        .where(eq(eventRegistrations.id, out.id));
      if (current) {
        await tx
          .update(eventRegistrations)
          .set({ status: "CONFIRMED", decidedAt: now, updatedAt: now })
          .where(eq(eventRegistrations.id, current.id));
      } else {
        // Never signed up (or withdrew): a fresh row, stamped now like any other.
        await tx.insert(eventRegistrations).values({
          eventId,
          studentId: dto.inStudentId,
          status: "CONFIRMED",
          decidedAt: now,
        });
      }
      const outgoing = await this.studentRef(out.studentId);
      return { result: undefined, history: { kind: "SWAPPED", out: outgoing, in: incoming } };
    });
    // Told the same way a promoted student is.
    this.announceSpots(event, [incoming.id]);
    return { ok: true };
  }

  /** The shotgun history, oldest first. Readable by whoever may see the event. */
  async history(eventId: string, user: AuthenticatedUser): Promise<ShotgunHistoryEntry[]> {
    await this.access.assertCanView(user, await this.loadEvent(eventId));
    const rows = await this.audit.trailOf(SHOTGUN_HISTORY_ENTITY, eventId);
    return rows.map((r) => ({
      ...(r.changes as ShotgunChange),
      id: r.id,
      at: r.at,
      actorName: r.actorName,
      impersonatorName: r.impersonatorName,
    }));
  }

  /** Append one line to the shotgun history. Never throws (audit swallows). */
  async recordHistory(
    actor: AuthenticatedUser,
    eventId: string,
    change: ShotgunChange,
  ): Promise<void> {
    await this.audit.record({
      userId: actor.sub,
      entityType: SHOTGUN_HISTORY_ENTITY,
      entityId: eventId,
      action: "UPDATE",
      changes: change,
    });
  }

  // ── Waitlist after publication ───────────────────────────────────────────

  /**
   * Run `change` in a transaction holding the event row lock, then hand the
   * spots still free on a published shotgun to the head of its waitlist. Once
   * committed (a rollback records and notifies nothing): write `change`'s
   * history line, then the promotion's, then notify the promoted students.
   *
   * Every writer of a shotgun's allocation (this, and `publishResults`) takes
   * the event lock BEFORE touching a registration row. That order is what
   * makes it safe: two concurrent cancellations serialise, the second counts
   * free spots after the first has committed, nobody is skipped or
   * double-booked, and no two writers can deadlock on each other's rows.
   * `change` receives the locked, current event row.
   */
  async withWaitlistRefill<T>(
    eventId: string,
    actor: AuthenticatedUser,
    change: (tx: Database, event: Event) => Promise<RosterChange<T>>,
  ): Promise<{ result: T; promotion: WaitlistPromotion | null }> {
    const out = await this.db.transaction(async (tx) => {
      const [locked] = await tx
        .select()
        .from(events)
        .where(eq(events.id, eventId))
        .for("update")
        .limit(1);
      if (!locked) throw new NotFoundException("Événement introuvable.");
      const changed = await change(tx, locked);
      return { ...changed, promotion: await this.promoteFromWaitlist(tx, eventId) };
    });
    if (out.history) await this.recordHistory(actor, eventId, out.history);
    if (out.promotion) {
      const { students: promoted } = out.promotion;
      await this.recordHistory(actor, eventId, { kind: "PROMOTED", students: promoted });
      this.announceSpots(
        { id: eventId, title: out.promotion.eventTitle },
        promoted.map((s) => s.id),
      );
    }
    return { result: out.result, promotion: out.promotion };
  }

  /** FCFS refill of a published shotgun. Only under `withWaitlistRefill`'s lock. */
  private async promoteFromWaitlist(
    tx: Database,
    eventId: string,
  ): Promise<WaitlistPromotion | null> {
    // Re-read after `change`: it may have raised the capacity.
    const [event] = await tx.select().from(events).where(eq(events.id, eventId)).limit(1);
    if (
      !event ||
      event.registrationMode !== "SHOTGUN" ||
      event.capacity === null ||
      event.publicationStatus !== "PUBLISHED"
    ) {
      return null;
    }
    const regs = await tx
      .select({
        id: eventRegistrations.id,
        studentId: eventRegistrations.studentId,
        registeredAt: eventRegistrations.registeredAt,
        status: eventRegistrations.status,
        firstName: students.firstName,
        lastName: students.lastName,
      })
      .from(eventRegistrations)
      .innerJoin(students, eq(students.id, eventRegistrations.studentId))
      .where(
        and(
          eq(eventRegistrations.eventId, eventId),
          inArray(eventRegistrations.status, ["CONFIRMED", "WAITLISTED"]),
          isNull(eventRegistrations.deletedAt),
        ),
      );
    const next = promote(regs, event.capacity);
    if (next.length === 0) return null;
    const now = new Date();
    await tx
      .update(eventRegistrations)
      .set({ status: "CONFIRMED", decidedAt: now, updatedAt: now })
      .where(
        inArray(
          eventRegistrations.id,
          next.map((r) => r.id),
        ),
      );
    return {
      eventId,
      eventTitle: event.title,
      students: next.map((r) => ({ id: r.studentId, name: fullName(r) })),
      registrationIds: next.map((r) => r.id),
    };
  }

  /** Tell students they now hold a spot (a promotion or a swap-in). */
  private announceSpots(event: Pick<Event, "id" | "title">, studentIds: string[]): void {
    if (studentIds.length === 0) return;
    const payload: EventSpotGrantedPayload = {
      eventId: event.id,
      eventTitle: event.title,
      studentIds,
    };
    this.emitter.emit(EVENT_SPOT_GRANTED, payload);
  }

  // ── Member-card scan (event door) ────────────────────────────────────────

  /** Non-throwing single-event load for the scan flow (bad/deleted id → null). */
  async loadEventForScan(eventId: string): Promise<Event | null> {
    const [row] = await this.db
      .select()
      .from(events)
      .where(and(eq(events.id, eventId), isNull(events.deletedAt)))
      .limit(1);
    return row ?? null;
  }

  /**
   * Who may scan attendees for THIS event. The standing `member-card` grant (and
   * BDI) = all-context access; BDE staff manage any event today; an A&C service
   * account only for its own events. V2 hook: add designated per-event staff here
   * once an `event_staff` table exists — scoped scanning without the standing grant.
   */
  assertEventScanAccess(
    event: Event,
    user: AuthenticatedUser,
    /**
     * Standing scanner authority, resolved by the caller from the PERSON rather
     * than the login (StudentsService.mayScanMemberCards). Passed in because a
     * BDE member working an event door is signed in on their phone with their
     * student account, which nothing here can recognise on its own. Defaults to
     * false so a caller that does not resolve it falls back to event scope.
     */
    staffScanner = false,
  ): void {
    // No behaviour change vs the old `group === BDI`: a bureau tier login is
    // BDE_STAFF and already returns two lines below. Routed through the
    // predicate so the guardrail in full-access.spec.ts can pin the raw
    // comparison to the three files that are allowed to keep it.
    if (hasFullAccess(user)) return;
    if (staffScanner) return;
    if (userHasGrant(user, "member-card", GrantLevel.READ)) return;
    if (user.group === AuthGroup.BDE_STAFF) return;
    if (user.group === AuthGroup.AC_ACCOUNT && event.ownerOrgId === effectiveOrgId(user)) return;
    throw new ForbiddenException("Tu n'es pas autorisé·e à scanner les entrées de cet événement.");
  }

  /**
   * Whether a student may enter an event, for the door scanner. Read-only; never
   * leaks a sealed shotgun allocation (pre-publish → RESULTS_NOT_PUBLISHED). The
   * `cotisantsOnly` flag is surfaced as info only — the registration verdict wins.
   * `register` already enforced it; this only catches a cotisation that lapsed
   * since (a demi past 1 March, the 31 August expiry, an archived payment).
   */
  async resolveEligibility(
    event: Event,
    studentId: string,
    isCotisant: boolean,
  ): Promise<EventEligibility> {
    // Informational events have no signup concept — skip the query entirely.
    if (event.opensAt === null) return decideEligibility(event, [], isCotisant);
    const rows = await this.db
      .select({ status: eventRegistrations.status })
      .from(eventRegistrations)
      .where(
        and(
          eq(eventRegistrations.eventId, event.id),
          eq(eventRegistrations.studentId, studentId),
          isNull(eventRegistrations.deletedAt),
        ),
      );
    return decideEligibility(event, rows, isCotisant);
  }

  // ── Helpers ──────────────────────────────────────────────────────────────

  private async requireStudent(user: AuthenticatedUser): Promise<string> {
    const studentId = await this.studentsService.findIdByAuthUser(user.sub);
    if (!studentId) {
      throw new ForbiddenException("Aucun profil étudiant n'est lié à ce compte.");
    }
    return studentId;
  }

  private async loadApproved(id: string): Promise<Event> {
    const [row] = await this.db
      .select()
      .from(events)
      .where(
        and(eq(events.id, id), eq(events.moderationStatus, "APPROVED"), isNull(events.deletedAt)),
      )
      .limit(1);
    if (!row) throw new NotFoundException("Événement introuvable.");
    return row;
  }

  /** The live event, whoever asks. Pair it with an `EventAccessService` check. */
  private async loadEvent(id: string): Promise<Event> {
    const [row] = await this.db
      .select()
      .from(events)
      .where(and(eq(events.id, id), isNull(events.deletedAt)))
      .limit(1);
    if (!row) throw new NotFoundException(`Événement ${id} introuvable`);
    return row;
  }

  /** A student's id and display name, for history lines and refusal copy. */
  private async studentRef(id: string): Promise<StudentRef> {
    const [row] = await this.db
      .select({ firstName: students.firstName, lastName: students.lastName })
      .from(students)
      .where(eq(students.id, id))
      .limit(1);
    if (!row) throw new NotFoundException("Étudiant·e introuvable.");
    return { id, name: fullName(row) };
  }

  private assertRegistrationOpen(event: Event): void {
    if (event.opensAt === null) {
      throw new BadRequestException("Cet événement n'accepte pas d'inscriptions.");
    }
    if (event.publicationStatus === "PUBLISHED") {
      throw new BadRequestException("Les inscriptions sont closes.");
    }
    const now = new Date();
    if (event.opensAt > now) {
      throw new BadRequestException("Les inscriptions ne sont pas encore ouvertes.");
    }
    if (event.closesAt && event.closesAt <= now) {
      throw new BadRequestException("Les inscriptions sont fermées.");
    }
  }

  private toPublic(
    event: Event,
    ownerOrgName: string | null,
    ownerOrgType: string | null,
    myStatus: string | null,
    count: Counts | undefined,
    now: Date,
    waitlistPosition: number | null,
  ): PublicEvent {
    return {
      id: event.id,
      title: event.title,
      description: event.description,
      location: event.location,
      coverImageUrl: event.coverImageUrl,
      startsAt: event.startsAt,
      endsAt: event.endsAt,
      registrationMode: event.registrationMode,
      capacity: event.capacity,
      opensAt: event.opensAt,
      closesAt: event.closesAt,
      ownerOrgId: event.ownerOrgId,
      ownerOrgName,
      ownerOrgType,
      derivedState: deriveState(event, myStatus, now),
      myRegistrationStatus: myStatus,
      participantCount: publicParticipantCount(event, count),
      formSchema: event.formSchema,
      cotisantsOnly: event.cotisantsOnly,
      waitlistPosition: event.showWaitlistRank ? waitlistPosition : null,
    };
  }

  /**
   * The student's 1-based place on each given waitlist, keyed by event id. Only
   * events whose organiser turned on `showWaitlistRank` are counted; pass the
   * events where the student is WAITLISTED.
   */
  private async waitlistPositions(
    studentId: string | null,
    candidates: Event[],
  ): Promise<Map<string, number>> {
    const map = new Map<string, number>();
    const ids = candidates.filter((e) => e.showWaitlistRank).map((e) => e.id);
    if (!studentId || ids.length === 0) return map;
    const rows = await this.db
      .select({ eventId: eventRegistrations.eventId, studentId: eventRegistrations.studentId })
      .from(eventRegistrations)
      .where(
        and(
          inArray(eventRegistrations.eventId, ids),
          eq(eventRegistrations.status, "WAITLISTED"),
          isNull(eventRegistrations.deletedAt),
        ),
      )
      .orderBy(asc(eventRegistrations.registeredAt), asc(eventRegistrations.id));
    const seen = new Map<string, number>();
    for (const r of rows) {
      const place = (seen.get(r.eventId) ?? 0) + 1;
      seen.set(r.eventId, place);
      if (r.studentId === studentId) map.set(r.eventId, place);
    }
    return map;
  }

  private async myStatusMap(
    studentId: string | null,
    eventIds: string[],
  ): Promise<Map<string, string>> {
    const map = new Map<string, string>();
    if (!studentId || eventIds.length === 0) return map;
    const rows = await this.db
      .select({ eventId: eventRegistrations.eventId, status: eventRegistrations.status })
      .from(eventRegistrations)
      .where(
        and(
          eq(eventRegistrations.studentId, studentId),
          inArray(eventRegistrations.eventId, eventIds),
          ne(eventRegistrations.status, "CANCELLED"),
          isNull(eventRegistrations.deletedAt),
        ),
      );
    for (const r of rows) map.set(r.eventId, r.status);
    return map;
  }

  /**
   * Each event's registrations by status, counting every student once at their
   * latest row (see `listForEvent`: cancel then re-register leaves several).
   */
  async latestStatusCounts(
    eventIds: string[],
  ): Promise<Map<string, Partial<Record<EventRegistrationStatus, number>>>> {
    const map = new Map<string, Partial<Record<EventRegistrationStatus, number>>>();
    if (eventIds.length === 0) return map;
    const latest = this.db
      .selectDistinctOn([eventRegistrations.eventId, eventRegistrations.studentId], {
        eventId: eventRegistrations.eventId,
        status: eventRegistrations.status,
      })
      .from(eventRegistrations)
      .where(
        and(inArray(eventRegistrations.eventId, eventIds), isNull(eventRegistrations.deletedAt)),
      )
      .orderBy(
        eventRegistrations.eventId,
        eventRegistrations.studentId,
        desc(eventRegistrations.registeredAt),
        desc(eventRegistrations.id),
      )
      .as("latest");
    const rows = await this.db
      .select({ eventId: latest.eventId, status: latest.status, count: sql<number>`count(*)::int` })
      .from(latest)
      .groupBy(latest.eventId, latest.status);
    for (const r of rows) map.set(r.eventId, { ...map.get(r.eventId), [r.status]: r.count });
    return map;
  }

  private async activeCounts(eventIds: string[]): Promise<Map<string, Counts>> {
    const map = new Map<string, Counts>();
    if (eventIds.length === 0) return map;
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
    for (const r of rows) map.set(r.eventId, { active: r.active, confirmed: r.confirmed });
    return map;
  }
}

/**
 * Pure door-verdict decision for the member-card scanner. Kept separate from the
 * DB read so the full matrix is unit-testable. `rows` = the student's non-deleted
 * registration rows for the event (empty for informational events).
 */
export function decideEligibility(
  event: Pick<Event, "opensAt" | "registrationMode" | "publicationStatus" | "cotisantsOnly">,
  rows: { status: string }[],
  isCotisant: boolean,
): EventEligibility {
  const cotisantsOnlyUnmet = event.cotisantsOnly && !isCotisant;
  // Informational events have no signup concept.
  if (event.opensAt === null) {
    return {
      verdict: "NO_REGISTRATION",
      status: null,
      resultsPublished: false,
      cotisantsOnlyUnmet,
    };
  }
  // The one-active partial-unique guarantees ≤1 non-CANCELLED row per student.
  const active = rows.find((r) => r.status !== "CANCELLED");
  const published = event.publicationStatus === "PUBLISHED";
  const base = { resultsPublished: published, cotisantsOnlyUnmet };

  if (!active) {
    // Distinguish a real withdrawal from never having registered.
    const cancelled = rows.length > 0;
    return {
      verdict: cancelled ? "CANCELLED" : "NOT_REGISTERED",
      status: cancelled ? "CANCELLED" : null,
      ...base,
    };
  }
  if (event.registrationMode === "OPEN") {
    return { verdict: "ALLOWED", status: active.status, ...base };
  }
  // SHOTGUN — never compute a provisional result before publication.
  if (!published) {
    return { verdict: "RESULTS_NOT_PUBLISHED", status: active.status, ...base };
  }
  if (active.status === "CONFIRMED") return { verdict: "ALLOWED", status: active.status, ...base };
  if (active.status === "REJECTED") return { verdict: "REJECTED", status: active.status, ...base };
  return { verdict: "WAITLISTED", status: active.status, ...base };
}

/** Lifecycle state from the event's window + publication + the caller's row. */
function deriveState(event: Event, myStatus: string | null, now: Date): EventDerivedState {
  if (event.opensAt === null) return "informational";
  if (event.publicationStatus === "PUBLISHED") {
    if (myStatus === "CONFIRMED") return "finished:positif";
    if (myStatus === "WAITLISTED") return "finished:liste-attente";
    if (myStatus === "REJECTED") return "finished:negatif";
    return "finished";
  }
  if (event.opensAt > now) return "not-yet-open";
  if (event.closesAt && event.closesAt <= now) return "closed-pending";
  return "open";
}

/** Participant count is only public for open events and published shotguns. */
function publicParticipantCount(event: Event, count: Counts | undefined): number | null {
  if (event.opensAt === null) return null;
  if (event.registrationMode === "OPEN") return count?.active ?? 0;
  return event.publicationStatus === "PUBLISHED" ? (count?.confirmed ?? 0) : null;
}

function fullName(s: { firstName: string; lastName: string }): string {
  return `${s.firstName} ${s.lastName}`.trim();
}

function isUniqueViolation(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code: string }).code === "23505"
  );
}
