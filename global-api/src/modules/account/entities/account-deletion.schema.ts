import { pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";

/**
 * Record of a self-service account deletion — kept AFTER the `user` row is gone.
 * Its purpose is operational: the `authentikSubject` is captured before deletion
 * so a BDE admin can complete the erasure **manually in Authentik** (the backend
 * has no Authentik admin API, so it can only wipe the local mirror). `authentikDeletedAt`
 * is set by an admin once they've deleted the identity upstream.
 *
 * Deliberately NOT FK'd to `user`/`students` (the user row is deleted; the student
 * row is anonymised but kept).
 */
export const accountDeletions = pgTable("account_deletions", {
  id: uuid("id").defaultRandom().primaryKey(),
  /** The deleted better-auth user id (dangling — the user row is gone). */
  userId: text("user_id").notNull(),
  /** The anonymised student row that was kept (retention refs), if any. */
  studentId: uuid("student_id"),
  /** The Authentik OIDC subject (`account.accountId`) — for MANUAL Authentik deletion. */
  authentikSubject: text("authentik_subject"),
  /**
   * The email the account signed in with, captured before the `user` row is
   * deleted. This is what an admin actually searches Authentik by.
   *
   * `authentikSubject` alone does not work: the OIDC providers use
   * `sub_mode: hashed_user_id`, so the subject is a per-provider hash that cannot
   * be looked up through Authentik's API or admin UI. Recording it as the only
   * handle left the follow-up step — the whole point of this table — impossible
   * to perform. Storing the address is the minimum that makes the manual erasure
   * completable; the row is deleted once `authentikDeletedAt` is set and the
   * retention window has passed.
   */
  email: text("email"),
  requestedAt: timestamp("requested_at", { withTimezone: true }).defaultNow().notNull(),
  /** Set by an admin once the upstream Authentik account has been deleted. */
  authentikDeletedAt: timestamp("authentik_deleted_at", { withTimezone: true }),
});

export type AccountDeletion = typeof accountDeletions.$inferSelect;
export type NewAccountDeletion = typeof accountDeletions.$inferInsert;
