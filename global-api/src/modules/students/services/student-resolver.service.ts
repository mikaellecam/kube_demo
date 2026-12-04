/*
 * Drizzle's `Database` and transaction `tx` types share the same query API
 * but their generic signatures don't line up cleanly. We type `DbOrTx` as
 * `any` (see below) and disable the cascading unsafe-* rules for the whole
 * file so the resolver code stays readable.
 */
/* eslint-disable @typescript-eslint/no-explicit-any,
   @typescript-eslint/no-unsafe-assignment,
   @typescript-eslint/no-unsafe-call,
   @typescript-eslint/no-unsafe-member-access,
   @typescript-eslint/no-unsafe-return */
import { ConflictException, Inject, Injectable } from "@nestjs/common";
import { and, eq, isNull, sql } from "drizzle-orm";
import { DATABASE_CONNECTION, type Database } from "@common/database/database.module";
import { AuditService } from "@common/audit/audit.service";
import { students, type Student } from "../entities/student.schema";
import { hasLiveIdentitySql, studentIdentities } from "../entities/student-identity.schema";
import { StudentAmbiguityReason, StudentMatchReason } from "../dto/student.dto";
import { normalizedFullName, normalizeName } from "./name-normalize";
import { graceUntilFromNow } from "./access-grace";
import { isSchoolEmail } from "@common/mail/school-domains";

type DbOrTx = any;

type StudentCreatedVia = (typeof students.$inferInsert)["createdVia"];

export interface ResolveInput {
  firstName: string;
  lastName: string;
  schoolEmail?: string | null;
  phone?: string | null;
  filiereId?: string | null;
  promotion?: string | null;
  matricule?: string | null;
  /** Authentik user id — set only on the self-claim path. */
  userId?: string | null;
  /** Which surface `userId` signs in on. Defaults to STUDENT. */
  identityKind?: StudentIdentityKind;
  allowNameMatch?: boolean;
  /**
   * "ROSTER" is excluded since V3.1 (D1): roster adds are link-only and may
   * never create a student. Students are created only via the BDE dashboard
   * (ADMIN / COTISATION / IMPORT) or the mobile/login flow (AUTHENTIK_CLAIM).
   */
  createdVia: Exclude<StudentCreatedVia, "ROSTER">;
  createdBy?: string | null;
}

type StudentIdentityKind = (typeof studentIdentities.$inferInsert)["kind"];
type StudentIdentityLinkedVia = (typeof studentIdentities.$inferInsert)["linkedVia"];

/** How a link should be recorded. Defaults describe the automatic sign-in path. */
export interface ClaimOptions {
  kind?: StudentIdentityKind;
  linkedVia?: StudentIdentityLinkedVia;
  linkedBy?: string | null;
}

export type ResolveOutcome =
  | { kind: "matched"; student: Student; matchedBy: StudentMatchReason }
  | { kind: "created"; student: Student }
  | { kind: "would-create"; preview: Pick<Student, "firstName" | "lastName" | "schoolEmail"> }
  | { kind: "ambiguous"; candidates: Student[]; reason: StudentAmbiguityReason };

/**
 * Single funnel for every entry vector: A&C rosters, cotisations, CSV import,
 * Authentik first-signin. Same matching rules everywhere, never auto-merges
 * on name alone.
 */
@Injectable()
export class StudentResolverService {
  constructor(
    @Inject(DATABASE_CONNECTION) private readonly db: Database,
    private readonly audit: AuditService,
  ) {}

  /**
   * Write path. Match, then claim/create as appropriate. The caller is
   * expected to handle the `ambiguous` outcome by surfacing candidates to a
   * human (no auto-merge).
   */
  async resolveOrCreate(input: ResolveInput, db: DbOrTx = this.db): Promise<ResolveOutcome> {
    const matched = await this.match(input, db);
    if (matched.kind === "ambiguous") return matched;
    if (matched.kind === "matched") {
      // Bind this login to the matched person if it isn't bound already.
      //
      // This used to be gated on `!matched.student.userId` — "only claim a row
      // nobody has claimed". That silently dropped every SECOND login: a BDE
      // member whose dashboard account had already created the row signed in on
      // mobile, matched it by schoolEmail, and was then skipped with no link, no
      // error and no log. `claim` is idempotent for a login already bound to
      // this same person, so the check is no longer needed here.
      if (input.userId) {
        const claimed = await this.claim(matched.student.id, input.userId, db, {
          kind: input.identityKind ?? "STUDENT",
        });
        return { kind: "matched", student: claimed, matchedBy: matched.matchedBy };
      }
      return matched;
    }
    // No match → insert new ghost (or claimed row if userId is set).
    const inserted = await this.insertNew(input, db);
    return { kind: "created", student: inserted };
  }

  /**
   * Read-only dry-run used by the import preview pipeline. Same matching
   * logic; if it would have created a new row, returns `would-create` so the
   * caller can render a preview without committing.
   */
  async dryRun(input: ResolveInput): Promise<ResolveOutcome> {
    const matched = await this.match(input, this.db);
    if (matched.kind === "ambiguous" || matched.kind === "matched") return matched;
    return {
      kind: "would-create",
      preview: {
        firstName: input.firstName,
        lastName: input.lastName,
        schoolEmail: input.schoolEmail ? input.schoolEmail.toLowerCase() : null,
      },
    };
  }

  /**
   * Attach a better-auth login to a person, idempotently.
   *
   * A person legitimately holds several logins (student address on mobile, BDE
   * address on the dashboard), so re-running this for a login already bound to
   * the SAME person is a no-op rather than an error. The invariant that remains
   * — and that the 409 below defends — is the other direction: one login must
   * never answer for two different people. That matters most on the automatic
   * path, where the studentId comes from a match rather than from a human.
   */
  async claim(
    studentId: string,
    userId: string,
    db: DbOrTx = this.db,
    opts: ClaimOptions = {},
  ): Promise<Student> {
    const [bound] = await db
      .select({ studentId: studentIdentities.studentId })
      .from(studentIdentities)
      .where(and(eq(studentIdentities.userId, userId), isNull(studentIdentities.revokedAt)))
      .limit(1);

    // The direction of the guard has INVERTED. It used to be "this student
    // already has a login, refuse" — which is now the normal case, a person
    // holding a student address and a BDE address. What must still never happen
    // is one login answering for two different people.
    if (bound && bound.studentId !== studentId) {
      throw new ConflictException({
        code: "STUDENT_ALREADY_CLAIMED",
        message: "Ce compte est déjà rattaché à un autre profil étudiant.",
      });
    }

    if (!bound) {
      await db.insert(studentIdentities).values({
        studentId,
        userId,
        kind: opts.kind ?? "STUDENT",
        linkedVia: opts.linkedVia ?? "AUTHENTIK_CLAIM",
        linkedBy: opts.linkedBy ?? null,
      });
      // First login on a row that was a ghost until now (a cotisation entry, a
      // BDI-created fiche): start its grace window here rather than at row
      // creation. Dating it from `created_at` would hand a ghost created last
      // year an already-expired window, locking the person out on the very
      // first request they ever make. Coalesced, so a second login on the same
      // person never restarts the clock.
      await db
        .update(students)
        .set({
          accessGraceUntil: sql`coalesce(${students.accessGraceUntil}, ${graceUntilFromNow()})`,
        })
        .where(eq(students.id, studentId));
      await this.audit.record({
        userId,
        entityType: "student",
        entityId: studentId,
        action: "UPDATE",
        changes: { linkedIdentity: { userId, kind: opts.kind ?? "STUDENT" } },
      });
    }

    const [row] = await db.select().from(students).where(eq(students.id, studentId)).limit(1);
    if (!row) {
      throw new ConflictException({
        code: "STUDENT_NOT_FOUND",
        message: "Ce profil étudiant n'existe plus.",
      });
    }
    return row;
  }

  // ───────────────────────────────────────────────────────────
  // Internals
  // ───────────────────────────────────────────────────────────

  private async match(
    input: ResolveInput,
    db: DbOrTx,
  ): Promise<
    | { kind: "matched"; student: Student; matchedBy: StudentMatchReason }
    | { kind: "ambiguous"; candidates: Student[]; reason: StudentAmbiguityReason }
    | { kind: "miss" }
  > {
    // 1. By login, through the identities table.
    //
    // The LIMIT 2 + ambiguity branch is a tripwire, not a real code path: the
    // partial unique on `student_identities (user_id) WHERE revoked_at IS NULL`
    // makes two live people per login impossible. It stays so that a broken
    // index announces itself instead of silently resolving to an arbitrary row.
    if (input.userId) {
      const rows = await db
        .select({ students })
        .from(studentIdentities)
        .innerJoin(students, eq(students.id, studentIdentities.studentId))
        .where(
          and(
            eq(studentIdentities.userId, input.userId),
            isNull(studentIdentities.revokedAt),
            isNull(students.archivedAt),
          ),
        )
        .limit(2)
        .then((r: { students: Student }[]) => r.map((x) => x.students));
      if (rows.length === 1) {
        return { kind: "matched", student: rows[0], matchedBy: StudentMatchReason.USER_ID };
      }
      if (rows.length > 1) {
        return {
          kind: "ambiguous",
          candidates: rows,
          reason: StudentAmbiguityReason.DUPLICATE_GHOSTS,
        };
      }
    }

    // 2. By schoolEmail (lowercased), but only where that address is either
    //    PROVEN or belongs to a row nobody can sign in as.
    //
    //    This predicate is load-bearing. Authentik lets a user edit their own
    //    email and does not verify the change, so without it the attack is:
    //    enroll with an address you control, activate, then switch your
    //    Authentik email to `victime@insa-hdf.fr`. Your row now carries that
    //    address, and when the real owner enrolls, THIS step matches them onto
    //    your record and binds their login to it.
    //
    //    Requiring `school_email_verified_at` alone would be too strong: it
    //    would stop a signing-in student fusing onto the cotisation ghost or
    //    BDI-created fiche that a staff member typed their address into, which
    //    is what this step exists for. The distinction that matters is not
    //    "proven" but "could an attacker have put it there" — and a row with no
    //    live identity has nobody behind it. Hence: unclaimed OR verified.
    if (input.schoolEmail) {
      const lower = input.schoolEmail.toLowerCase();
      const rows = await db
        .select()
        .from(students)
        .where(
          and(
            eq(students.schoolEmail, lower),
            isNull(students.archivedAt),
            sql`(${students.schoolEmailVerifiedAt} IS NOT NULL OR NOT ${hasLiveIdentitySql})`,
          ),
        )
        .limit(2);
      if (rows.length === 1) {
        return { kind: "matched", student: rows[0], matchedBy: StudentMatchReason.SCHOOL_EMAIL };
      }
      if (rows.length > 1) {
        return {
          kind: "ambiguous",
          candidates: rows,
          reason: StudentAmbiguityReason.DUPLICATE_GHOSTS,
        };
      }
    }

    // 3. By matricule (reserved; usually null today).
    if (input.matricule) {
      const rows = await db
        .select()
        .from(students)
        .where(and(eq(students.matricule, input.matricule), isNull(students.archivedAt)))
        .limit(2);
      if (rows.length === 1) {
        return { kind: "matched", student: rows[0], matchedBy: StudentMatchReason.MATRICULE };
      }
      if (rows.length > 1) {
        return {
          kind: "ambiguous",
          candidates: rows,
          reason: StudentAmbiguityReason.DUPLICATE_GHOSTS,
        };
      }
    }

    // 4. By normalized name + filière + promotion.
    //
    // Skipped when the caller supplied the name about itself rather than a
    // reviewer confirming it — see `ResolveInput.allowNameMatch`. A miss here
    // falls through to `insertNew`, which is the correct outcome for a
    // first-time sign-in: its own fresh row, for a human to merge later if it
    // turns out to duplicate a ghost.
    if (input.allowNameMatch === false) return { kind: "miss" };

    const normName = normalizedFullName(input.firstName, input.lastName);
    const conditions = [eq(students.normalizedFullName, normName), isNull(students.archivedAt)];
    // Both nullable; we want NULL-matches NULL (i.e. coalesce).
    if (input.filiereId) {
      conditions.push(eq(students.filiereId, input.filiereId));
    } else {
      conditions.push(isNull(students.filiereId));
    }
    if (input.promotion) {
      conditions.push(eq(students.promotion, input.promotion));
    } else {
      conditions.push(isNull(students.promotion));
    }
    const rows = await db
      .select()
      .from(students)
      .where(and(...conditions))
      .limit(5);
    // A name match is a QUESTION, never an answer - even when only one row
    // comes back.
    //
    // Names are not identifying: homonyms exist, and since students can edit
    // their own name, one can be made to collide with someone else's on
    // purpose. Attaching silently on a single hit meant an admin entering a
    // cotisation for one Jean Dupont could land it on another's record, with
    // nothing on screen to say a match had happened at all.
    //
    // So every name hit is returned as `ambiguous` for a human to confirm. The
    // caller surfaces the candidates; the automatic paths never get here at all
    // (they pass `allowNameMatch: false` and returned above).
    if (rows.length > 0) {
      return {
        kind: "ambiguous",
        candidates: rows,
        reason:
          rows.length === 1
            ? StudentAmbiguityReason.NAME_MATCH_NEEDS_REVIEW
            : StudentAmbiguityReason.MULTIPLE_NAME_MATCH,
      };
    }

    return { kind: "miss" };
  }

  private async insertNew(input: ResolveInput, db: DbOrTx): Promise<Student> {
    const [row] = await db
      .insert(students)
      .values({
        firstName: input.firstName.trim(),
        lastName: input.lastName.trim(),
        normalizedFullName: normalizedFullName(input.firstName, input.lastName),
        ...routeEmail(input.schoolEmail),
        // A row created WITH a login starts its grace window now. A ghost gets
        // none: there is nobody to lock out until someone signs in as it, and
        // `claim` stamps it at that moment instead.
        accessGraceUntil: input.userId ? graceUntilFromNow() : null,
        phone: input.phone ?? null,
        filiereId: input.filiereId ?? null,
        promotion: input.promotion ?? null,
        matricule: input.matricule ?? null,
        createdVia: input.createdVia,
        createdBy: input.createdBy ?? null,
      })
      .returning();
    // A person created BY a sign-in gets their identity immediately; a ghost
    // (cotisation at a desk, CSV import, admin entry) gets none until someone
    // actually signs in as them. Zero identities is what "Fantôme" now means.
    if (input.userId) {
      await db.insert(studentIdentities).values({
        studentId: row.id,
        userId: input.userId,
        kind: input.identityKind ?? "STUDENT",
        linkedVia: "AUTHENTIK_CLAIM",
      });
    }
    await this.audit.record({
      userId: input.createdBy ?? input.userId ?? row.id,
      entityType: "student",
      entityId: row.id,
      action: "CREATE",
      changes: { createdVia: input.createdVia, claimed: Boolean(input.userId) },
    });
    return row;
  }
}

/**
 * Decide which column an address belongs in.
 *
 * `schoolEmail` is a MATCHING key, so it must only ever hold a school address —
 * a personal one there would be matched on, and personal addresses are chosen
 * rather than assigned. `personalEmail` is matched on by nothing, which is the
 * whole reason it is a separate column rather than a flag.
 *
 * Note what this does NOT do: it never stamps `schoolEmailVerifiedAt`. A school
 * domain is a fact about the string, not proof that the caller reads that
 * mailbox, and the only thing that establishes the latter is entering the code
 * from `POST /api/me/school-email/confirm`.
 */
function routeEmail(email: string | null | undefined): {
  schoolEmail: string | null;
  personalEmail: string | null;
} {
  const lower = email ? email.trim().toLowerCase() : null;
  if (!lower) return { schoolEmail: null, personalEmail: null };
  return isSchoolEmail(lower)
    ? { schoolEmail: lower, personalEmail: null }
    : { schoolEmail: null, personalEmail: lower };
}

export { normalizeName };
