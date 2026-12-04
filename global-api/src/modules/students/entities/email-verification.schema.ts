import { index, integer, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { students } from "./student.schema";

/**
 * One attempt to prove a school mailbox.
 *
 * The student types their `@insa-hdf.fr` / `@uphf.fr` address, a six-digit code
 * is mailed to it, and entering that code back promotes the address to
 * `students.school_email` + `school_email_verified_at`. Confirmation, never
 * assertion: the proof is that they could read the mailbox.
 *
 * No `baseColumns`. These rows are transient and never soft-deleted — but they
 * are also NOT deleted on use, because they are what the send limits are
 * counted from. `consumedAt` retires a row without removing it from those
 * windows.
 *
 * They are the send ledger as much as they are pending state. Brevo scales the
 * plan automatically on overage, so an unbounded sender does not fail, it
 * bills; the three windows read off this table are what stop that.
 */
export const emailVerifications = pgTable(
  "email_verifications",
  {
    id: uuid("id").defaultRandom().primaryKey(),

    studentId: uuid("student_id")
      .notNull()
      .references(() => students.id, { onDelete: "cascade" }),

    /** The address being proven, lowercased. */
    email: text("email").notNull(),

    /**
     * SHA-256 of the six digits. Hashed because the row is readable by anything
     * with DB access and a live code is a bearer token for someone's identity —
     * not because six digits resist a brute force, which is what `attempts` is
     * for.
     */
    codeHash: text("code_hash").notNull(),

    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),

    /** Wrong guesses so far. The row dies at the cap, forcing a new send. */
    attempts: integer("attempts").notNull().default(0),

    /** Set when the code is accepted. A consumed row can never be reused. */
    consumedAt: timestamp("consumed_at", { withTimezone: true }),

    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => ({
    /** Per-student send window, and finding the live code at confirm time. */
    idxStudent: index("email_verifications_student_idx").on(t.studentId, t.createdAt),
    /**
     * Per-target send window. Keyed on the ADDRESS rather than the caller, so
     * many accounts cannot combine to flood one mailbox — which is the nuisance
     * case when someone types an address that is not theirs.
     */
    idxEmail: index("email_verifications_email_idx").on(t.email, t.createdAt),
  }),
);

export type EmailVerification = typeof emailVerifications.$inferSelect;
export type NewEmailVerification = typeof emailVerifications.$inferInsert;
