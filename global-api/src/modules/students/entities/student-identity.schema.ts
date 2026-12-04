import { sql } from "drizzle-orm";
import { index, pgEnum, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { user } from "@common/auth/entities/user.schema";
import { students } from "./student.schema";

/**
 * Which surface this login is for. A person's `@insa-hdf.fr` account is
 * STUDENT (mobile); a `@bde-insa-hdf.com` account is STAFF (dashboard).
 * Informational — authorization comes from the Authentik group on the login
 * itself, never from this column.
 */
export const studentIdentityKindEnum = pgEnum("student_identity_kind", ["STUDENT", "STAFF"]);

/** How the link came to exist. Drives audit/UX, never authorization. */
export const studentIdentityLinkedViaEnum = pgEnum("student_identity_linked_via", [
  "AUTHENTIK_CLAIM",
  "SELF_SERVICE",
  "ADMIN",
  "MIGRATION",
]);

/**
 * The logins that belong to one person.
 *
 * Replaces the 1:1 `students.user_id` column. A BDE member holds two or three
 * Authentik accounts — a student address, a personal BDE address, sometimes a
 * shared position address — and Authentik has one `email` per user and no alias
 * concept, so those are irreducibly separate `user` rows. One `students` row is
 * the person; the rows here are the ways they can sign in.
 *
 * Role/service accounts (`user.is_role_account`) are NEVER linked: the
 * `bdi@` address is handed to the next BDI each mandate, and an `a&c-account`
 * is shared across a bureau. Attaching either to a person would hand their
 * successor that person's card, cotisation and profile.
 */
export const studentIdentities = pgTable(
  "student_identities",
  {
    id: uuid("id").defaultRandom().primaryKey(),

    studentId: uuid("student_id")
      .notNull()
      .references(() => students.id, { onDelete: "cascade" }),

    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),

    kind: studentIdentityKindEnum("kind").notNull(),
    linkedVia: studentIdentityLinkedViaEnum("linked_via").notNull(),

    /** Who performed the link. NULL for the automatic sign-in claim. */
    linkedBy: text("linked_by").references(() => user.id, { onDelete: "set null" }),

    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),

    /**
     * Set when the link is severed — the person archived, the identity
     * unlinked, or one of several logins deleted. See the partial unique below
     * for why this is a soft revoke rather than a delete.
     */
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (t) => ({
    /**
     * A login belongs to at most one person — but only while live.
     *
     * The predicate is load-bearing, and 0054 is why. Archiving a student is a
     * SOFT delete; if the archived person's identity kept reserving `user_id`,
     * their next sign-in would try to INSERT a fresh row, collide, and have the
     * error swallowed by the auto-claim — leaving them with no profile and
     * onboarding failing with "Aucun profil étudiant n'est lié à ce compte."
     * That is the exact bug 0054 fixed on `students`; a plain UNIQUE here would
     * reintroduce it. Revoking instead of reserving lets a returning person
     * re-link the same login.
     */
    uniqUser: uniqueIndex("student_identities_user_uniq")
      .on(t.userId)
      .where(sql`"revoked_at" IS NULL`),
    idxStudent: index("student_identities_student_idx").on(t.studentId),
  }),
);

export type StudentIdentity = typeof studentIdentities.$inferSelect;
export type NewStudentIdentity = typeof studentIdentities.$inferInsert;

/**
 * The `isClaimed` signal: does this person have at least one live login?
 *
 * Correlated subquery rather than a join, deliberately — a join to
 * `student_identities` returns one row per LOGIN, so anyone holding both a
 * student and a BDE account would appear twice in any list that used it.
 *
 * Table names are spelled out because this is interpolated into selects that
 * use `students` unaliased. It is not safe inside a query that aliases the
 * table.
 */
export const hasLiveIdentitySql = sql<boolean>`EXISTS (
  SELECT 1 FROM "student_identities" si
  WHERE si."student_id" = "students"."id" AND si."revoked_at" IS NULL
)`;
