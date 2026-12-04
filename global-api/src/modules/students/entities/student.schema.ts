import { sql } from "drizzle-orm";
import {
  date,
  index,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { user } from "@common/auth/entities/user.schema";
import { filieres } from "@modules/ecole/filieres/entities/filiere.schema";

/**
 * How the student row was first inserted. Drives audit/UX. Ghost rows have
 * `createdVia != 'AUTHENTIK_CLAIM'` and `userId IS NULL`.
 */
export const studentCreatedViaEnum = pgEnum("student_created_via", [
  "AUTHENTIK_CLAIM",
  "COTISATION",
  "ROSTER",
  "IMPORT",
  "ADMIN",
]);

/**
 * The canonical "person" entity, anchored by INSA email when known.
 * Every entry vector (cotisation, A&C roster, mobile signin, import) funnels
 * through StudentResolverService and lands on (or creates) exactly one row
 * here.
 *
 * Soft-deleted via `archivedAt` (no `deletedAt` — matches the cotisants/
 * org_members convention; audit log is the trail of record).
 */
export const students = pgTable(
  "students",
  {
    id: uuid("id").defaultRandom().primaryKey(),

    firstName: text("first_name").notNull(),
    lastName: text("last_name").notNull(),

    /**
     * `normalizeName(firstName) + "|" + normalizeName(lastName)`. Maintained
     * by the service layer on every insert/update. Indexed for fast
     * accent-insensitive name search.
     */
    normalizedFullName: text("normalized_full_name").notNull(),

    /**
     * The school address (`@insa-hdf.fr` / `@uphf.fr`). Lowercased on insert.
     * THE dedup key. Unique index permits NULL (Postgres allows multiple NULLs
     * in a unique index), which is what ghosts without an email need.
     *
     * INVARIANT: only ever holds an address somebody PROVED they can read —
     * either because Authentik delivered the enrollment link to it, or because
     * they entered the code mailed by `POST /api/me/school-email/confirm`.
     * A personal address never lands here; it goes to `personalEmail`.
     * Do not relax that: this column is a matching key, so an unproven value
     * would let one person's login attach to another person's record.
     */
    schoolEmail: text("school_email"),

    /**
     * When the school address was proven. NULL means unproven, which is the
     * normal state for a 1A/3A who registered before their mailbox existed.
     *
     * Separate from `schoolEmail IS NOT NULL` on purpose: cotisation ghosts and
     * BDI-created fiches carry a staff-typed address that nobody has proven, so
     * "has an address" and "the address is proven" are genuinely different.
     */
    schoolEmailVerifiedAt: timestamp("school_email_verified_at", { withTimezone: true }),

    /**
     * The address they signed up with when it is NOT a school one (a Gmail, in
     * practice). Contact/display only.
     *
     * Deliberately NOT a matching key and NOT unique: it is self-chosen and
     * unproven as a statement about identity, and making it either would hand
     * back the takeover primitive that keeping `schoolEmail` proven removes.
     */
    personalEmail: text("personal_email"),

    /**
     * How long an unverified account keeps full access.
     *
     * Interaction (event registration, member card, subscriptions) requires a
     * proven school address. The whole point of allowing personal addresses is
     * that 1A and 3A entrants have no mailbox at the rentrée, so gating them on
     * one immediately would lock out precisely the cohort the change exists
     * for. This is the bridge: full access until the date, read-only after it.
     *
     * Stamped when the person first gets a login. Extendable by hand for a
     * genuine edge case; NULL means no grace (an unclaimed ghost, which has
     * nobody to lock out anyway).
     */
    accessGraceUntil: timestamp("access_grace_until", { withTimezone: true }),

    bdeEmail: text("bde_email"),
    phone: text("phone"),

    /** Emergency contact ("Ta daronne") — optional, set from the mobile settings. */
    emergencyContactPhone: text("emergency_contact_phone"),
    emergencyContactRelation: text("emergency_contact_relation"),

    filiereId: uuid("filiere_id").references(() => filieres.id, { onDelete: "set null" }),
    promotion: text("promotion"),

    /** Date of birth (no time/tz). Collected during the mobile student onboarding. */
    birthDate: date("birth_date"),

    /** Reserved. Authentik does not expose this claim today. */
    matricule: text("matricule"),

    createdVia: studentCreatedViaEnum("created_via").notNull(),
    createdBy: text("created_by").references(() => user.id, { onDelete: "set null" }),

    /**
     * Set when the student finishes the mobile onboarding (personal-info step).
     * Drives the `needsOnboarding` flag in GET /api/me. One-way: null → set.
     */
    onboardedAt: timestamp("onboarded_at", { withTimezone: true }),

    notes: text("notes"),

    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
  },
  (t) => ({
    // PARTIAL uniques (archived_at IS NULL): an archived student must NOT reserve
    // its identity keys, so a returning/re-created student can claim the same
    // user_id / email / matricule. Without this, a dashboard "delete" (soft
    // archive) locks the person out on next login (auto-claim re-insert collides).
    uniqSchoolEmail: uniqueIndex("students_school_email_uniq")
      .on(t.schoolEmail)
      .where(sql`"archived_at" IS NULL`),
    uniqBdeEmail: uniqueIndex("students_bde_email_uniq")
      .on(t.bdeEmail)
      .where(sql`"archived_at" IS NULL`),
    uniqMatricule: uniqueIndex("students_matricule_uniq")
      .on(t.matricule)
      .where(sql`"archived_at" IS NULL`),
    idxNormalizedName: index("students_normalized_name_idx").on(t.normalizedFullName),
    idxFiliereId: index("students_filiere_idx").on(t.filiereId),
  }),
);

export type Student = typeof students.$inferSelect;
export type NewStudent = typeof students.$inferInsert;
