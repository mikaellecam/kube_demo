import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { and, desc, eq, getTableColumns, ilike, isNull, or, sql, type SQL } from "drizzle-orm";
import { DATABASE_CONNECTION, type Database } from "@common/database/database.module";
import { AuditService } from "@common/audit/audit.service";
import { user } from "@common/auth/entities/user.schema";
import { AuthGroup, hasFullAccess, type AuthenticatedUser } from "@common/auth/types";
import { isSchoolEmail } from "@common/mail/school-domains";
import { students, type Student } from "../entities/student.schema";
import { studentIdentities, hasLiveIdentitySql } from "../entities/student-identity.schema";
import { orgMemberships } from "@modules/memberships/entities/org-membership.schema";
import {
  ambiguityMessage,
  CreateStudentDto,
  StudentQueryDto,
  StudentSearchDto,
  UpdateStudentDto,
} from "../dto/student.dto";
import { CompleteOnboardingDto, UpdateMyProfileDto } from "../dto/onboarding.dto";
import type { PaginatedResult } from "@common/dto/pagination.dto";
import { StudentResolverService } from "./student-resolver.service";
import { normalizedFullName, normalizeName } from "./name-normalize";
import { FilieresService } from "@modules/ecole/filieres/services/filieres.service";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type DbOrTx = any;

@Injectable()
export class StudentsService {
  constructor(
    @Inject(DATABASE_CONNECTION) private readonly db: Database,
    private readonly audit: AuditService,
    private readonly resolver: StudentResolverService,
    private readonly filieres: FilieresService,
  ) {}

  async list(query: StudentQueryDto): Promise<PaginatedResult<Student>> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 50;
    const conditions: SQL[] = [isNull(students.archivedAt)];
    if (query.search) {
      const term = `%${query.search}%`;
      conditions.push(
        or(
          ilike(students.firstName, term),
          ilike(students.lastName, term),
          ilike(students.schoolEmail, term),
          // Included since personal addresses became a normal way to sign up:
          // a 1A who registered before their mailbox existed has NO school
          // address at all, so leaving this out made them unfindable by e-mail.
          ilike(students.personalEmail, term),
          ilike(students.normalizedFullName, `%${query.search.toLowerCase()}%`),
        )!,
      );
    }
    if (query.filiereId) conditions.push(eq(students.filiereId, query.filiereId));
    if (query.promotion) conditions.push(eq(students.promotion, query.promotion));
    // "Claimed" now means "has at least one live login", not "user_id is set".
    if (query.claimed === true) conditions.push(hasLiveIdentitySql);
    if (query.claimed === false) conditions.push(sql`NOT ${hasLiveIdentitySql}`);

    const where = and(...conditions);
    const [rows, totalRows] = await Promise.all([
      this.db
        .select()
        .from(students)
        .where(where)
        .orderBy(desc(students.createdAt))
        .limit(limit)
        .offset((page - 1) * limit),
      this.db
        .select({ count: sql<number>`count(*)::int` })
        .from(students)
        .where(where),
    ]);
    const total = totalRows[0]?.count ?? 0;
    return { data: rows, total, page, limit, totalPages: Math.ceil(total / limit) || 1 };
  }

  async findById(id: string): Promise<Student> {
    const [row] = await this.db.select().from(students).where(eq(students.id, id)).limit(1);
    if (!row) throw new NotFoundException(`Student ${id} not found`);
    return row;
  }

  /**
   * Resolve the student row id for an authenticated login.
   *
   * THE resolution funnel — every student-facing feature (member card, push
   * registration, notification scoping, subscriptions, event registration)
   * goes through here, so this is the one place that decides "which person is
   * signing in".
   *
   * A person may hold several Authentik accounts (a student address, a personal
   * BDE address); all of them resolve to the same `students` row via
   * `student_identities`. The partial unique on `(user_id) WHERE revoked_at IS
   * NULL` guarantees at most one live identity per login, so the `limit(1)` is
   * deterministic rather than arbitrary.
   *
   * Returns null when this login is linked to nobody.
   *
   * Note there is deliberately no `bdeEmail` fallback any more: matching on a
   * typed email string is what let a staff account bind itself to someone
   * else's student row. Linking is now an explicit, proven act.
   */
  async findIdByAuthUser(userId: string): Promise<string | null> {
    const [row] = await this.db
      .select({ id: students.id })
      .from(studentIdentities)
      .innerJoin(students, eq(students.id, studentIdentities.studentId))
      .where(
        and(
          eq(studentIdentities.userId, userId),
          isNull(studentIdentities.revokedAt),
          isNull(students.archivedAt),
        ),
      )
      .limit(1);
    return row?.id ?? null;
  }

  /** Whether anyone can currently sign in as this person. The `isClaimed` truth. */
  async hasLiveIdentity(studentId: string): Promise<boolean> {
    const [row] = await this.db
      .select({ id: studentIdentities.id })
      .from(studentIdentities)
      .where(and(eq(studentIdentities.studentId, studentId), isNull(studentIdentities.revokedAt)))
      .limit(1);
    return Boolean(row);
  }

  /**
   * Does this person hold a BDE account?
   *
   * Scanner access follows BDE MEMBERSHIP, not the `member-card` grant: every
   * BDE member may scan, and nobody else. That has to be answered about the
   * PERSON rather than the login, because a member's phone is signed in with
   * their `@insa-hdf.fr` student account, which sits in the `students` Authentik
   * group and holds no grants of its own.
   *
   * Two signals, because the three linking paths do not leave the same trace:
   *  - a live identity whose login is in `bde` or `bdi`. Authoritative, and the
   *    only one that covers a BDI-performed `claim`, which writes no address.
   *  - `bde_email` on the fiche, for a person whose BDE address was recorded
   *    without their staff login ever being linked (roster import, BDI edit).
   *    Only a BDE or BDI login can ever write that column, so it is never a
   *    student asserting membership for themselves.
   *
   * Deliberately NOT time-bounded. A departed member keeps this until a BDI
   * revokes the identity or clears the address (`PATCH /students/:id/unlink-bde`
   * exists for exactly that rotation). Removing them from the Authentik group
   * does not revoke it on its own, because `user.groups` is only rewritten when
   * that login next signs in.
   */
  async isBdeMember(studentId: string): Promise<boolean> {
    const [row] = await this.db
      .select({
        bdeEmail: students.bdeEmail,
        // The outer column is spelled out, NOT interpolated as ${students.id}.
        // Drizzle renders an interpolated column UNQUALIFIED in a select list
        // (it only qualifies in where/join), so that emitted a bare `"id"`
        // inside a subquery that aliases two tables, and every GET /api/me for
        // a student died with `column reference "id" is ambiguous`. Same reason
        // hasLiveIdentitySql spells its table out.
        hasBdeLogin: sql<boolean>`EXISTS (
          SELECT 1 FROM "student_identities" si
          JOIN "user" u ON u."id" = si."user_id"
          WHERE si."student_id" = "students"."id"
            AND si."revoked_at" IS NULL
            AND u."disabledAt" IS NULL
            AND u."groups" && ARRAY['bde', 'bdi']::text[]
        )`,
      })
      .from(students)
      .where(and(eq(students.id, studentId), isNull(students.archivedAt)))
      .limit(1);
    if (!row) return false;
    return row.bdeEmail !== null || row.hasBdeLogin;
  }

  /**
   * The live BDE or BDI logins that answer for this person: the same set
   * `isBdeMember` probes, returned so a caller can ask what those logins may
   * do. A member's phone holds a student login with no grants, so a grant
   * question about the PERSON (the inventory WRITE grant) has to be asked of
   * these rows instead.
   */
  async bdeLoginsOf(
    studentId: string,
  ): Promise<{ userId: string; groups: string[]; fullAccess: boolean }[]> {
    return this.db
      .select({ userId: user.id, groups: user.groups, fullAccess: user.fullAccess })
      .from(studentIdentities)
      .innerJoin(user, eq(user.id, studentIdentities.userId))
      .where(
        and(
          eq(studentIdentities.studentId, studentId),
          isNull(studentIdentities.revokedAt),
          isNull(user.disabledAt),
          sql`${user.groups} && ARRAY['bde', 'bdi']::text[]`,
        ),
      );
  }

  /**
   * May this caller open the member-card scanner?
   *
   * THE single definition. `GET /api/me` surfaces it so the app knows whether to
   * show the tile, and MemberCardService enforces it on the scan itself. Two
   * readers, one predicate, so the button and the endpoint cannot disagree.
   */
  async mayScanMemberCards(
    user: AuthenticatedUser,
    /**
     * The person behind `user`, when the caller has already resolved it. Pass it
     * to skip a second `findIdByAuthUser` on `GET /api/me`, which is on the hot
     * path and has resolved the same row a few lines earlier. `undefined` means
     * "not resolved, look it up"; `null` means "resolved, and there is none".
     */
    studentId?: string | null,
  ): Promise<boolean> {
    // hasFullAccess already covers BDI and the bureau tier - the raw
    // `group === BDI` comparison is pinned to three files by full-access.spec.ts
    // and must not be reintroduced here.
    if (hasFullAccess(user)) return true;
    if (user.group === AuthGroup.BDE_STAFF) return true;
    // A BDE member signed in with their student login: resolve the person, then
    // ask whether any of their OTHER logins is a BDE one.
    const id = studentId === undefined ? await this.findIdByAuthUser(user.sub) : studentId;
    return id ? this.isBdeMember(id) : false;
  }

  /**
   * Typeahead for the `<StudentCombobox />`: one query string matched against
   * schoolEmail / personalEmail / bdeEmail (prefix) and the accent-insensitive
   * normalized full name (stored as "first|last" — query spaces become
   * wildcards so "jean dupont" matches). Email-prefix matches rank first.
   *
   * `personalEmail` is in here on purpose even though it is never a MATCHING
   * key. Finding a person and deciding who a login belongs to are different
   * questions: at the cotisation desk somebody has to be locatable by whatever
   * address they actually gave, and a first-year who signed up before their
   * mailbox existed has no other one.
   */
  async search(dto: StudentSearchDto): Promise<(Student & { isClaimed: boolean })[]> {
    const q = dto.query.trim();
    // Email matching is ANCHORED (prefix, not substring). An unanchored `%q%`
    // over three columns is a full scan and, more importantly, a scrape oracle:
    // the caller does not need to know an address to hit one. A prefix means they
    // must know how it starts, which is exactly how someone types a colleague's
    // address into a typeahead. Names stay substring-matched — people search
    // "dupont", not "jean.dupont" — but the 4-character floor in the DTO bounds
    // how much a single call can return.
    const emailPrefix = `${q.toLowerCase()}%`;
    const nameTerm = `%${normalizeName(q).replace(/\s+/g, "%")}%`;

    return this.db
      .select({ ...getTableColumns(students), isClaimed: hasLiveIdentitySql })
      .from(students)
      .where(
        and(
          isNull(students.archivedAt),
          or(
            ilike(students.schoolEmail, emailPrefix),
            ilike(students.personalEmail, emailPrefix),
            ilike(students.bdeEmail, emailPrefix),
            ilike(students.normalizedFullName, nameTerm),
          ),
        ),
      )
      .orderBy(
        sql`CASE WHEN ${students.schoolEmail} ILIKE ${emailPrefix} THEN 0 ELSE 1 END`,
        students.lastName,
        students.firstName,
      )
      .limit(8);
  }

  async create(dto: CreateStudentDto, createdBy: string): Promise<Student> {
    // Admin-created rows still go through the resolver so we never silently
    // duplicate an existing ghost.
    const outcome = await this.resolver.resolveOrCreate({
      firstName: dto.firstName,
      lastName: dto.lastName,
      schoolEmail: dto.schoolEmail ?? null,
      phone: dto.phone ?? null,
      filiereId: dto.filiereId ?? null,
      promotion: dto.promotion ?? null,
      matricule: dto.matricule ?? null,
      createdVia: "ADMIN",
      createdBy,
    });
    if (outcome.kind === "ambiguous") {
      throw new ConflictException({
        code: "STUDENT_AMBIGUOUS",
        reason: outcome.reason,
        // The dashboard's interceptor toasts `message`; without it a 409 that
        // needs a decision shows as a generic failure with nothing to act on.
        message: ambiguityMessage(outcome.reason, outcome.candidates),
        candidates: outcome.candidates,
      });
    }
    if (outcome.kind === "would-create") {
      throw new BadRequestException("dryRun outcome leaked from resolveOrCreate");
    }
    return outcome.student;
  }

  async update(id: string, dto: UpdateStudentDto): Promise<Student> {
    const existing = await this.findById(id);
    // schoolEmail is immutable once someone can sign in as this person.
    // "Claimed" is the existence of a live identity, not a non-null column.
    //
    // The refusal message used to say "change it in Authentik first", which was
    // never true (nothing reads an Authentik email change back into this column)
    // and is now actively misleading: the address is proven by the student
    // entering a code mailed to it, and SchoolEmailVerificationService is the
    // only writer. Letting a BDI overwrite it here would launder a typed value
    // into a verified one, on a column the resolver matches against.
    //
    // Normalised once, so the guard and the patch below compare the same
    // string: a raw comparison refused a resubmit that differed only in case.
    const nextSchoolEmail =
      dto.schoolEmail === undefined ? undefined : dto.schoolEmail.trim().toLowerCase() || null;
    if (
      nextSchoolEmail !== undefined &&
      nextSchoolEmail !== existing.schoolEmail &&
      (await this.hasLiveIdentity(id))
    ) {
      throw new BadRequestException(
        "L'adresse école d'un étudiant rattaché ne se modifie pas ici. Il doit la confirmer depuis l'application.",
      );
    }
    const patch: Partial<typeof students.$inferInsert> = { updatedAt: new Date() };
    if (dto.firstName !== undefined) patch.firstName = dto.firstName.trim();
    if (dto.lastName !== undefined) patch.lastName = dto.lastName.trim();
    if (dto.firstName !== undefined || dto.lastName !== undefined) {
      patch.normalizedFullName = normalizedFullName(
        dto.firstName ?? existing.firstName,
        dto.lastName ?? existing.lastName,
      );
    }
    if (nextSchoolEmail !== undefined) {
      patch.schoolEmail = nextSchoolEmail;
      // A re-pointed address has been proven by nobody. Keeping the old stamp
      // would hand the new one a verification it never got, and that stamp is
      // what `canStudentInteract` and the resolver's schoolEmail step read.
      // Only reachable on an unclaimed row (the guard above), so there is
      // nobody to demote.
      if (nextSchoolEmail !== existing.schoolEmail) patch.schoolEmailVerifiedAt = null;
    }
    if (dto.personalEmail !== undefined) {
      const personal = dto.personalEmail ? dto.personalEmail.trim().toLowerCase() : null;
      // Keeps the two columns meaning what they document: `schoolEmail` is the
      // matching key and the only column a school address belongs in. Routing
      // it there silently instead would launder a staff-typed address into the
      // guarded column, so this refuses rather than moves.
      if (personal && isSchoolEmail(personal)) {
        throw new BadRequestException(
          "Cette adresse est une adresse école : renseigne-la dans le champ Email école.",
        );
      }
      patch.personalEmail = personal;
    }
    if (dto.bdeEmail !== undefined) {
      const bde = dto.bdeEmail ? dto.bdeEmail.trim().toLowerCase() : null;
      // `students_bde_email_uniq` is a partial unique, so a duplicate is a 500
      // from Postgres unless it is caught here. Checked rather than caught so
      // the message can name the fiche already holding the address.
      if (bde && bde !== existing.bdeEmail) await this.assertBdeEmailFree(bde, id);
      patch.bdeEmail = bde;
    }
    if (dto.phone !== undefined) patch.phone = dto.phone || null;
    if (dto.filiereId !== undefined) patch.filiereId = dto.filiereId || null;
    if (dto.promotion !== undefined) patch.promotion = dto.promotion || null;
    if (dto.matricule !== undefined) patch.matricule = dto.matricule || null;
    if (dto.notes !== undefined) patch.notes = dto.notes || null;

    const [row] = await this.db.update(students).set(patch).where(eq(students.id, id)).returning();
    return row;
  }

  /**
   * Self-service personal-info update from the mobile settings. Only the fields a
   * student may edit themselves — name & schoolEmail stay Authentik-owned and are
   * not in `UpdateMyProfileDto`.
   */
  async updatePersonalInfo(studentId: string, dto: UpdateMyProfileDto): Promise<Student> {
    await this.findById(studentId);
    // Truthy, not `!== undefined`: an explicit null is a request to CLEAR the
    // filière (cycle préparatoire), and there is nothing to assert about it.
    if (dto.filiereId) await this.filieres.assertAssignable(dto.filiereId);

    const patch: Partial<typeof students.$inferInsert> = { updatedAt: new Date() };
    if (dto.firstName !== undefined) patch.firstName = dto.firstName.trim();
    if (dto.lastName !== undefined) patch.lastName = dto.lastName.trim();
    // Never cleared: the phone is mandatory since GENERAL-153, so a null is ignored.
    if (dto.phone) patch.phone = dto.phone.trim();
    if (dto.birthDate !== undefined) patch.birthDate = dto.birthDate;
    if (dto.filiereId !== undefined) patch.filiereId = dto.filiereId ?? null;
    if (dto.promotion !== undefined) patch.promotion = dto.promotion;
    if (dto.emergencyContactPhone !== undefined)
      patch.emergencyContactPhone = dto.emergencyContactPhone || null;
    if (dto.emergencyContactRelation !== undefined)
      patch.emergencyContactRelation = dto.emergencyContactRelation || null;

    // `normalized_full_name` is DERIVED, and the derivation has to be redone
    // here or it silently rots: it is what the BDI typeahead searches and what
    // the resolver's dedup compares, so a renamed student would stop being
    // findable under their new name and keep matching their old one.
    if (patch.firstName !== undefined || patch.lastName !== undefined) {
      const existing = await this.findById(studentId);
      patch.normalizedFullName = normalizedFullName(
        patch.firstName ?? existing.firstName,
        patch.lastName ?? existing.lastName,
      );
    }

    const [row] = await this.db
      .update(students)
      .set(patch)
      .where(eq(students.id, studentId))
      .returning();

    // Audited because a name is how a human recognises a record: it appears on
    // pôle rosters, cotisation lists and the member card, and self-service edits
    // are the one path where it changes without staff involvement.
    if (patch.firstName !== undefined || patch.lastName !== undefined) {
      await this.audit.record({
        userId: studentId,
        entityType: "student",
        entityId: studentId,
        action: "UPDATE",
        changes: { selfRename: { firstName: row.firstName, lastName: row.lastName } },
      });
    }
    return row;
  }

  /**
   * Student self-service onboarding (mobile). The student's row already exists
   * and is linked through `student_identities` (SessionGuard links on every
   * student session), so we resolve by login and fill in filière / promotion /
   * DOB / phone. `onboardedAt` is stamped once and never reset — it gates
   * `needsOnboarding` in GET /api/me, and because it lives on the PERSON, a
   * second login for someone already onboarded correctly skips the flow.
   */
  async completeOnboarding(userId: string, dto: CompleteOnboardingDto): Promise<Student> {
    const [existing] = await this.db
      .select(getTableColumns(students))
      .from(studentIdentities)
      .innerJoin(students, eq(students.id, studentIdentities.studentId))
      .where(
        and(
          eq(studentIdentities.userId, userId),
          isNull(studentIdentities.revokedAt),
          isNull(students.archivedAt),
        ),
      )
      .limit(1);
    if (!existing) {
      // The SessionGuard auto-claim should have created/linked a student on login.
      // If it didn't (e.g. an ambiguous match, or a rare auto-claim failure), the
      // student can't self-serve — surface a stable code so the app shows a
      // "contact the BDE" message instead of a generic error.
      throw new NotFoundException({
        code: "NO_STUDENT_PROFILE",
        message: "Aucun profil étudiant n'est lié à ce compte.",
      });
    }
    // Validates the FK exists and is not archived (throws otherwise). Skipped
    // when none was sent: 1A and 2A are cycle préparatoire and have no filière.
    if (dto.filiereId) await this.filieres.assertAssignable(dto.filiereId);

    const [row] = await this.db
      .update(students)
      .set({
        filiereId: dto.filiereId ?? null,
        promotion: dto.promotion,
        birthDate: dto.birthDate,
        // Stored as typed, like the profile edit. Matching never reads it raw:
        // both sides of a comparison go through `phoneKey`.
        phone: dto.phone.trim(),
        onboardedAt: existing.onboardedAt ?? new Date(),
        updatedAt: new Date(),
      })
      .where(eq(students.id, existing.id))
      .returning();
    return row;
  }

  /**
   * Refuse a BDE address already held by another live fiche.
   *
   * Not merely a uniqueness check: `bdeEmail` is one of the two things
   * `isBdeMember` reads, so the same address on two fiches would hand
   * member-card scanner access to whichever of them nobody meant.
   */
  private async assertBdeEmailFree(bdeEmail: string, exceptId: string): Promise<void> {
    const [taken] = await this.db
      .select({ firstName: students.firstName, lastName: students.lastName })
      .from(students)
      .where(
        and(
          eq(students.bdeEmail, bdeEmail),
          isNull(students.archivedAt),
          sql`${students.id} <> ${exceptId}`,
        ),
      )
      .limit(1);
    if (taken) {
      throw new ConflictException({
        code: "BDE_EMAIL_TAKEN",
        message: `Cette adresse BDE est déjà rattachée à la fiche de ${taken.firstName} ${taken.lastName}.`,
      });
    }
  }

  async unlinkBdeEmail(id: string): Promise<Student> {
    await this.findById(id);
    const [row] = await this.db
      .update(students)
      .set({ bdeEmail: null, updatedAt: new Date() })
      .where(eq(students.id, id))
      .returning();
    return row;
  }

  async archive(id: string): Promise<Student> {
    await this.findById(id);
    const [openMembership] = await this.db
      .select({ id: orgMemberships.id })
      .from(orgMemberships)
      .where(and(eq(orgMemberships.studentId, id), isNull(orgMemberships.archivedAt)))
      .limit(1);
    if (openMembership) {
      throw new ConflictException(
        "Cannot archive student with active A&C memberships — archive the memberships first.",
      );
    }
    const now = new Date();
    return this.db.transaction(async (tx) => {
      // Revoking the identities is not bookkeeping — it is the 0054 fix.
      //
      // Archiving is a SOFT delete, and the resolver only ever matches
      // non-archived people. If the archived person's logins kept reserving
      // `student_identities.user_id`, their next sign-in would match nothing,
      // fall through to inserting a fresh row, collide on the partial unique,
      // and have the error swallowed by the auto-claim — leaving them with no
      // profile and onboarding stuck on "Aucun profil étudiant n'est lié à ce
      // compte." Revoking frees the login to be re-linked if they come back.
      await tx
        .update(studentIdentities)
        .set({ revokedAt: now })
        .where(and(eq(studentIdentities.studentId, id), isNull(studentIdentities.revokedAt)));

      const [row] = await tx
        .update(students)
        .set({ archivedAt: now, updatedAt: now })
        .where(eq(students.id, id))
        .returning();
      return row;
    });
  }

  /**
   * Admin merge: re-point everything from `mergeIds` to `keepId`, archive the
   * losers, copy any non-null fields the keeper is missing.
   *
   * This used to refuse when a loser carried a different `userId` than the
   * keeper — "clear the Authentik link first". That restriction existed only
   * because a person could hold exactly one login. Two rows that each have
   * their own login is now precisely the duplicate this tool exists to repair
   * (a BDE member whose dashboard and mobile accounts made separate rows), so
   * the logins are simply moved onto the keeper along with everything else.
   */
  async merge(
    keepId: string,
    mergeIds: string[],
    performedBy: string,
  ): Promise<{ kept: Student; mergedIds: string[] }> {
    if (mergeIds.includes(keepId)) {
      throw new BadRequestException("Cannot merge a student into itself");
    }
    return this.db.transaction(async (tx) => {
      const [keep] = await tx.select().from(students).where(eq(students.id, keepId)).limit(1);
      if (!keep) throw new NotFoundException(`Student ${keepId} not found`);

      const loserRows = await tx
        .select()
        .from(students)
        .where(and(isNull(students.archivedAt), or(...mergeIds.map((id) => eq(students.id, id)))));
      if (loserRows.length !== mergeIds.length) {
        throw new NotFoundException(`One or more merge candidates not found (or already archived)`);
      }

      // Two live cotisations for one mandate cannot become one person's: the
      // partial `cotisants_student_mandate_uniq` rejects the move. Nor can the
      // merge archive one itself, since each is a ledger entry and only
      // `CotisantsService.archive` unwinds it (shrunk batch or compensating
      // expense). Whether it is one payment recorded twice or a real double
      // payment owed a refund is a human call, made from the register.
      const doubled = await tx.execute<{ mandate_year: string }>(sql`
        SELECT "mandate_year" FROM "cotisants"
        WHERE "archived_at" IS NULL
          AND "student_id" IN (${sql.join(
            [keepId, ...mergeIds].map((id) => sql`${id}`),
            sql`, `,
          )})
        GROUP BY "mandate_year" HAVING count(*) > 1`);
      if (doubled.rows.length > 0) {
        throw new ConflictException({
          code: "DUPLICATE_COTISATION",
          message: `Les deux fiches ont chacune une cotisation ${doubled.rows.map((r) => r.mandate_year).join(", ")}. Annule le doublon depuis le registre des cotisants, puis relance la fusion.`,
        });
      }

      // Re-point everything the losers own. Collisions on a uniqueness key keep
      // the keeper's row and archive the loser's.
      for (const loser of loserRows) {
        await this.movePointsToKeeper(tx, loser.id, keep.id);
      }

      // Archive losers + audit per row + summary.
      //
      // BEFORE the field copy below, and that order is load-bearing since
      // migration 0054 made the identity uniques partial on `archived_at`:
      // `school_email`, `bde_email` and `matricule` are copied off the loser,
      // so while the loser is still LIVE the copy puts two live rows on the
      // same key and Postgres rejects the whole transaction with
      // `students_school_email_uniq`. That is exactly the BDE-member repair the
      // merge exists for (keeper holds the BDE login with no school address,
      // loser holds the student one). Archived, the loser no longer reserves
      // the key and the copy lands.
      for (const loser of loserRows) {
        await tx
          .update(students)
          .set({
            archivedAt: new Date(),
            updatedAt: new Date(),
            notes: appendMergeNote(loser.notes, keep.id),
          })
          .where(eq(students.id, loser.id));
        await this.audit.record({
          userId: performedBy,
          entityType: "student",
          entityId: loser.id,
          action: "UPDATE",
          changes: { mergedInto: keep.id, snapshot: loser },
        });
      }

      // Copy fields the keeper is missing.
      const merged = mergeFieldsOnto(keep, loserRows);
      const [updated] = await tx
        .update(students)
        .set({ ...merged, updatedAt: new Date() })
        .where(eq(students.id, keep.id))
        .returning();

      await this.audit.record({
        userId: performedBy,
        entityType: "student_merge",
        entityId: keep.id,
        action: "CREATE",
        changes: { keepId: keep.id, mergedIds: mergeIds, performedBy },
      });

      return { kept: updated, mergedIds: loserRows.map((l) => l.id) };
    });
  }

  /**
   * BDI attaches a login to a person by hand — the escape hatch for
   * EMAIL_NAME_MISMATCH / DUPLICATE_GHOSTS, and the repair path for a BDE member
   * whose accounts ended up on separate rows.
   *
   * The "already claimed by a different user" check that used to live here is
   * gone: a person holding several logins is the normal case now, and the real
   * invariant (one login must not answer for two people) is enforced inside
   * `resolver.claim`.
   */
  async claim(id: string, userId: string, performedBy: string): Promise<Student> {
    await this.findById(id);

    // A position account is not a person. `bdi@` is handed to the next holder
    // each mandate and an `a&c-account` is shared across a bureau, so linking
    // either would give whoever inherits it this person's card and cotisation.
    const [target] = await this.db
      .select({ isRoleAccount: user.isRoleAccount })
      .from(user)
      .where(eq(user.id, userId))
      .limit(1);
    if (!target) throw new NotFoundException(`Auth user ${userId} not found`);
    if (target.isRoleAccount) {
      throw new ConflictException({
        code: "ROLE_ACCOUNT_NOT_LINKABLE",
        message: "Ce compte est un compte de fonction et ne peut pas être rattaché à une personne.",
      });
    }

    const claimed = await this.resolver.claim(id, userId, this.db, {
      kind: "STAFF",
      linkedVia: "ADMIN",
      linkedBy: performedBy,
    });
    await this.audit.record({
      userId: performedBy,
      entityType: "student",
      entityId: id,
      action: "UPDATE",
      changes: { manualClaim: { userId } },
    });
    return claimed;
  }

  /** The logins that can currently sign in as this person (BDI fiche view). */
  async listIdentities(id: string) {
    // The BDI route: 404 on an id that is not a person, before listing nothing.
    await this.findById(id);
    return this.identitiesOf(id);
  }

  /**
   * The same list without the existence probe.
   *
   * `GET /api/me` resolved the person through `student_identities` a few lines
   * earlier, so re-reading the row costs a `SELECT *` on the endpoint the app's
   * tab layout blocks on, and turns a row vanishing in between into a 500 on the
   * one request that must never fail.
   */
  identitiesOf(studentId: string) {
    return this.db
      .select({
        id: studentIdentities.id,
        userId: studentIdentities.userId,
        email: user.email,
        kind: studentIdentities.kind,
        linkedVia: studentIdentities.linkedVia,
        createdAt: studentIdentities.createdAt,
      })
      .from(studentIdentities)
      .innerJoin(user, eq(user.id, studentIdentities.userId))
      .where(and(eq(studentIdentities.studentId, studentId), isNull(studentIdentities.revokedAt)))
      .orderBy(studentIdentities.createdAt);
  }

  /**
   * Sever one login from a person — the counterpart to `claim`, and the fix for
   * a mis-link (someone typed a colleague's address during onboarding).
   *
   * Revoked, not deleted: the partial unique ignores revoked rows, so the login
   * is free to be re-linked, and the history of who was attached when survives
   * for the audit trail.
   */
  async unlinkIdentity(id: string, identityId: string, performedBy: string): Promise<void> {
    const [row] = await this.db
      .update(studentIdentities)
      .set({ revokedAt: new Date() })
      .where(
        and(
          eq(studentIdentities.id, identityId),
          eq(studentIdentities.studentId, id),
          isNull(studentIdentities.revokedAt),
        ),
      )
      .returning();
    if (!row) {
      throw new NotFoundException(`No live identity ${identityId} on student ${id}`);
    }
    await this.audit.record({
      userId: performedBy,
      entityType: "student",
      entityId: id,
      action: "UPDATE",
      changes: { unlinkIdentity: { identityId, userId: row.userId } },
    });
  }

  /**
   * Re-point all `org_memberships` rows from `loserId` to `keeperId`,
   * archiving on uniqueness collision.
   *
   * The `tx` parameter is typed loosely (`DbOrTx = any`) to dodge drizzle's
   * generic surface; the unsafe-* rules are disabled inside this method body.
   */
  /* eslint-disable @typescript-eslint/no-unsafe-assignment,
     @typescript-eslint/no-unsafe-call,
     @typescript-eslint/no-unsafe-member-access,
     @typescript-eslint/no-unsafe-argument */
  private async movePointsToKeeper(tx: DbOrTx, loserId: string, keeperId: string): Promise<void> {
    const loserMemberships = await tx
      .select()
      .from(orgMemberships)
      .where(eq(orgMemberships.studentId, loserId));

    // NB: no early return when there are no memberships. There used to be one,
    // which would now skip every other table below — and a duplicate created by
    // one person's two logins typically has no A&C membership at all.

    // Find which (orgId, mandate) pairs the keeper already owns.
    //
    // ARCHIVED rows are excluded, and that filter is load-bearing since
    // migration 0081 made `org_memberships_student_org_mandate_uniq` partial on
    // `archived_at`. Without it: the keeper holds only an ARCHIVED row for
    // (org X, 2025-2026), the loser holds a LIVE one, the key matches, and the
    // branch below archives the loser's live membership instead of repointing
    // it. The person comes out of the merge with no live membership at all,
    // inside a transaction, with nothing in the UI saying so. An archived row no
    // longer reserves the slot, so it must no longer count as owning it.
    const keeperRows = await tx
      .select({ orgId: orgMemberships.orgId, mandateYear: orgMemberships.mandateYear })
      .from(orgMemberships)
      .where(and(eq(orgMemberships.studentId, keeperId), isNull(orgMemberships.archivedAt)));
    const keeperKey = new Set(
      keeperRows.map((r: { orgId: string; mandateYear: string }) => `${r.orgId}|${r.mandateYear}`),
    );

    for (const m of loserMemberships) {
      const key = `${m.orgId}|${m.mandateYear}`;
      if (keeperKey.has(key)) {
        // Collision: archive the loser's row.
        await tx
          .update(orgMemberships)
          .set({ archivedAt: new Date(), updatedAt: new Date() })
          .where(eq(orgMemberships.id, m.id));
      } else {
        await tx
          .update(orgMemberships)
          .set({ studentId: keeperId, updatedAt: new Date() })
          .where(eq(orgMemberships.id, m.id));
        keeperKey.add(key);
      }
    }

    await this.moveRemainingPoints(tx, loserId, keeperId);
  }

  /**
   * Everything else that FKs `students.id`.
   *
   * Ten tables reference a student; this used to move two of them, so a merge
   * left the person's BDE pôle seat, event registrations, check-ins, push
   * tokens, subscriptions and problem reports pointing at the archived loser —
   * which is exactly the row the roster keeps rendering as "Fantôme".
   *
   * Three shapes:
   *  - a partial unique keyed on the student → neutralise the live collision by
   *    soft-deleting the loser's row, then move the rest (soft-deleted rows can
   *    never collide, so they move freely). `org_memberships` joined this group
   *    in migration 0081, and `ac_alumni` was born in it;
   *  - a NON-partial unique → soft-deleting does not free the key, so the
   *    colliding loser row is deleted outright;
   *  - no unique on the student → a plain move.
   */
  private async moveRemainingPoints(tx: DbOrTx, loserId: string, keeperId: string): Promise<void> {
    // ── partial uniques: soft-delete the collision, then move everything ──
    await tx.execute(sql`
      UPDATE "bde_pole_members" l SET "deleted_at" = now(), "updated_at" = now()
      WHERE l."student_id" = ${loserId} AND l."deleted_at" IS NULL
        AND EXISTS (SELECT 1 FROM "bde_pole_members" k
                    WHERE k."student_id" = ${keeperId} AND k."deleted_at" IS NULL
                      AND k."mandate_year" = l."mandate_year")`);
    await tx.execute(
      sql`UPDATE "bde_pole_members" SET "student_id" = ${keeperId}, "updated_at" = now() WHERE "student_id" = ${loserId}`,
    );

    await tx.execute(sql`
      UPDATE "ac_alumni" l SET "deleted_at" = now(), "updated_at" = now()
      WHERE l."student_id" = ${loserId} AND l."deleted_at" IS NULL
        AND EXISTS (SELECT 1 FROM "ac_alumni" k
                    WHERE k."student_id" = ${keeperId} AND k."deleted_at" IS NULL
                      AND k."org_id" = l."org_id")`);
    await tx.execute(
      sql`UPDATE "ac_alumni" SET "student_id" = ${keeperId}, "updated_at" = now() WHERE "student_id" = ${loserId}`,
    );

    // A&C dashboard access (migration 0087). "Soft-delete" is `revoked_at`.
    await tx.execute(sql`
      UPDATE "ac_access" l SET "revoked_at" = now()
      WHERE l."student_id" = ${loserId} AND l."revoked_at" IS NULL
        AND EXISTS (SELECT 1 FROM "ac_access" k
                    WHERE k."student_id" = ${keeperId} AND k."revoked_at" IS NULL
                      AND k."org_id" = l."org_id")`);
    await tx.execute(
      sql`UPDATE "ac_access" SET "student_id" = ${keeperId} WHERE "student_id" = ${loserId}`,
    );

    await tx.execute(sql`
      UPDATE "event_registrations" l SET "deleted_at" = now(), "updated_at" = now()
      WHERE l."student_id" = ${loserId} AND l."deleted_at" IS NULL AND l."status" <> 'CANCELLED'
        AND EXISTS (SELECT 1 FROM "event_registrations" k
                    WHERE k."student_id" = ${keeperId} AND k."deleted_at" IS NULL
                      AND k."status" <> 'CANCELLED' AND k."event_id" = l."event_id")`);
    await tx.execute(
      sql`UPDATE "event_registrations" SET "student_id" = ${keeperId}, "updated_at" = now() WHERE "student_id" = ${loserId}`,
    );

    await tx.execute(sql`
      UPDATE "event_check_ins" l SET "deleted_at" = now(), "updated_at" = now()
      WHERE l."student_id" = ${loserId} AND l."deleted_at" IS NULL
        AND EXISTS (SELECT 1 FROM "event_check_ins" k
                    WHERE k."student_id" = ${keeperId} AND k."deleted_at" IS NULL
                      AND k."event_id" = l."event_id")`);
    await tx.execute(
      sql`UPDATE "event_check_ins" SET "student_id" = ${keeperId}, "updated_at" = now() WHERE "student_id" = ${loserId}`,
    );

    // Event project responsables (GENERAL-161).
    await tx.execute(sql`
      UPDATE "event_project_responsables" l SET "deleted_at" = now(), "updated_at" = now()
      WHERE l."student_id" = ${loserId} AND l."deleted_at" IS NULL
        AND EXISTS (SELECT 1 FROM "event_project_responsables" k
                    WHERE k."student_id" = ${keeperId} AND k."deleted_at" IS NULL
                      AND k."project_id" = l."project_id")`);
    await tx.execute(
      sql`UPDATE "event_project_responsables" SET "student_id" = ${keeperId}, "updated_at" = now() WHERE "student_id" = ${loserId}`,
    );

    // Event project task assignees (GENERAL-162).
    await tx.execute(sql`
      UPDATE "event_project_task_assignees" l SET "deleted_at" = now(), "updated_at" = now()
      WHERE l."student_id" = ${loserId} AND l."deleted_at" IS NULL
        AND EXISTS (SELECT 1 FROM "event_project_task_assignees" k
                    WHERE k."student_id" = ${keeperId} AND k."deleted_at" IS NULL
                      AND k."task_id" = l."task_id")`);
    await tx.execute(
      sql`UPDATE "event_project_task_assignees" SET "student_id" = ${keeperId}, "updated_at" = now() WHERE "student_id" = ${loserId}`,
    );

    // Event staff shift assignees (GENERAL-170).
    await tx.execute(sql`
      UPDATE "event_project_shift_assignees" l SET "deleted_at" = now(), "updated_at" = now()
      WHERE l."student_id" = ${loserId} AND l."deleted_at" IS NULL
        AND EXISTS (SELECT 1 FROM "event_project_shift_assignees" k
                    WHERE k."student_id" = ${keeperId} AND k."deleted_at" IS NULL
                      AND k."shift_id" = l."shift_id")`);
    await tx.execute(
      sql`UPDATE "event_project_shift_assignees" SET "student_id" = ${keeperId}, "updated_at" = now() WHERE "student_id" = ${loserId}`,
    );

    // Event planning block leads (GENERAL-169): no uniqueness, a plain move.
    await tx.execute(
      sql`UPDATE "event_project_blocks" SET "lead_student_id" = ${keeperId}, "updated_at" = now() WHERE "lead_student_id" = ${loserId}`,
    );

    // ── non-partial uniques: the key stays reserved after a soft delete ──
    await tx.execute(sql`
      DELETE FROM "org_subscriptions" l
      WHERE l."student_id" = ${loserId}
        AND EXISTS (SELECT 1 FROM "org_subscriptions" k
                    WHERE k."student_id" = ${keeperId} AND k."org_id" = l."org_id")`);
    await tx.execute(
      sql`UPDATE "org_subscriptions" SET "student_id" = ${keeperId} WHERE "student_id" = ${loserId}`,
    );

    await tx.execute(sql`
      DELETE FROM "notification_preferences" l
      WHERE l."student_id" = ${loserId}
        AND EXISTS (SELECT 1 FROM "notification_preferences" k
                    WHERE k."student_id" = ${keeperId} AND k."category" = l."category")`);
    await tx.execute(
      sql`UPDATE "notification_preferences" SET "student_id" = ${keeperId} WHERE "student_id" = ${loserId}`,
    );

    // `cotisants` IS partial-unique on (student, mandate), but a live collision
    // is refused up front in `merge()` (each row is a ledger entry), so what
    // reaches here moves freely.
    await tx.execute(
      sql`UPDATE "cotisants" SET "student_id" = ${keeperId} WHERE "student_id" = ${loserId}`,
    );

    // ── no uniqueness on the student: plain moves ──
    await tx.execute(
      sql`UPDATE "notifications" SET "recipient_student_id" = ${keeperId} WHERE "recipient_student_id" = ${loserId}`,
    );
    await tx.execute(
      sql`UPDATE "push_device_tokens" SET "student_id" = ${keeperId} WHERE "student_id" = ${loserId}`,
    );
    await tx.execute(
      sql`UPDATE "problem_reports" SET "student_id" = ${keeperId} WHERE "student_id" = ${loserId}`,
    );

    // Colocs: one live coloc and one pending request per person, partial on
    // `deleted_at`. The keeper's wins a collision, as everywhere above.
    await tx.execute(sql`
      UPDATE "colocs" l SET "deleted_at" = now(), "updated_at" = now()
      WHERE l."owner_student_id" = ${loserId} AND l."deleted_at" IS NULL
        AND EXISTS (SELECT 1 FROM "colocs" k
                    WHERE k."owner_student_id" = ${keeperId} AND k."deleted_at" IS NULL)`);
    await tx.execute(
      sql`UPDATE "colocs" SET "owner_student_id" = ${keeperId}, "updated_at" = now() WHERE "owner_student_id" = ${loserId}`,
    );
    await tx.execute(sql`
      UPDATE "coloc_revisions" l SET "deleted_at" = now(), "updated_at" = now()
      WHERE l."student_id" = ${loserId} AND l."status" = 'PENDING' AND l."deleted_at" IS NULL
        AND EXISTS (SELECT 1 FROM "coloc_revisions" k
                    WHERE k."student_id" = ${keeperId} AND k."status" = 'PENDING'
                      AND k."deleted_at" IS NULL)`);
    await tx.execute(
      sql`UPDATE "coloc_revisions" SET "student_id" = ${keeperId}, "updated_at" = now() WHERE "student_id" = ${loserId}`,
    );
    // Transfers carry no uniqueness on the student: plain moves.
    await tx.execute(
      sql`UPDATE "coloc_transfers" SET "from_student_id" = ${keeperId}, "updated_at" = now() WHERE "from_student_id" = ${loserId}`,
    );
    await tx.execute(
      sql`UPDATE "coloc_transfers" SET "to_student_id" = ${keeperId}, "updated_at" = now() WHERE "to_student_id" = ${loserId}`,
    );

    // The logins themselves. `student_identities` is unique on user_id, not on
    // student_id, so several logins land on the keeper without collision — which
    // is the whole point: merging the duplicate rows a BDE member's two accounts
    // created leaves one person holding both.
    await tx.execute(
      sql`UPDATE "student_identities" SET "student_id" = ${keeperId} WHERE "student_id" = ${loserId}`,
    );
  }
  /* eslint-enable */
}

function mergeFieldsOnto(keep: Student, losers: Student[]): Partial<typeof students.$inferInsert> {
  const patch: Partial<typeof students.$inferInsert> = {};
  // For each nullable field on keep, take the first non-null from losers.
  const pick = <K extends keyof Student>(field: K): Student[K] | undefined => {
    if (keep[field] != null) return undefined;
    for (const l of losers) {
      if (l[field] != null) return l[field];
    }
    return undefined;
  };
  // `userId`/`claimedAt` are gone from this list: the logins move as
  // `student_identities` rows, not as a copied column. `bdeEmail` and the
  // personal fields ARE here — leaving `bdeEmail` out meant merging a BDE
  // member's duplicate severed their dashboard link and sent them straight
  // back through onboarding.
  const fields: (keyof Student)[] = [
    "schoolEmail",
    "bdeEmail",
    "phone",
    "birthDate",
    "onboardedAt",
    "emergencyContactPhone",
    "emergencyContactRelation",
    "filiereId",
    "promotion",
    "matricule",
  ];
  for (const f of fields) {
    const v = pick(f);
    if (v !== undefined) {
      (patch as Record<string, unknown>)[f] = v;
    }
  }
  return patch;
}

function appendMergeNote(existing: string | null, keepId: string): string {
  const stamp = `[merged into ${keepId} on ${new Date().toISOString()}]`;
  return existing ? `${existing}\n${stamp}` : stamp;
}
