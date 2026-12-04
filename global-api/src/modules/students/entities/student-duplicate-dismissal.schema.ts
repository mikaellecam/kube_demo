import { pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { user } from "@common/auth/entities/user.schema";
import { students } from "./student.schema";

/**
 * "These two are not the same person."
 *
 * The duplicates queue recomputes its suggestions on every read, because a
 * student who signs up today must appear against their ghost today. Without a
 * record of what has been rejected, the same non-pair would resurface on every
 * single read, forever, and the queue would never reach zero. That is the whole
 * job of this table.
 *
 * Hard rows, no soft delete: a BDI who changes their mind deletes the dismissal
 * and the pair comes back.
 */
export const studentDuplicateDismissals = pgTable(
  "student_duplicate_dismissals",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    /** The claimed record the pair was suggested against. */
    keptStudentId: uuid("kept_student_id")
      .notNull()
      .references(() => students.id, { onDelete: "cascade" }),
    /** The ghost that was suggested as its duplicate. */
    ghostStudentId: uuid("ghost_student_id")
      .notNull()
      .references(() => students.id, { onDelete: "cascade" }),
    dismissedBy: text("dismissed_by").references(() => user.id, { onDelete: "set null" }),
    dismissedAt: timestamp("dismissed_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => ({
    uniqPair: uniqueIndex("student_duplicate_dismissals_pair_uniq").on(
      t.keptStudentId,
      t.ghostStudentId,
    ),
  }),
);

export type StudentDuplicateDismissal = typeof studentDuplicateDismissals.$inferSelect;
