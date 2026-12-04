import { index, pgEnum, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { baseColumns } from "@common/database/base-columns";
import { students } from "@modules/students/entities/student.schema";
import { colocs } from "./coloc.schema";

export const colocTransferStatusEnum = pgEnum("coloc_transfer_status", [
  "PENDING",
  "ACCEPTED",
  "REFUSED",
  "CANCELLED",
]);

/**
 * An owner handing their coloc to another student (GENERAL-143). The recipient
 * must accept in the app; until then nothing changes hands. One pending
 * transfer per coloc, so an owner cannot fan emails out to many addresses.
 */
export const colocTransfers = pgTable(
  "coloc_transfers",
  {
    ...baseColumns,
    colocId: uuid("coloc_id")
      .notNull()
      .references(() => colocs.id),
    fromStudentId: uuid("from_student_id")
      .notNull()
      .references(() => students.id),
    toStudentId: uuid("to_student_id")
      .notNull()
      .references(() => students.id),
    /** The address the owner typed, which is where the notice email goes. */
    recipientEmail: text("recipient_email").notNull(),
    status: colocTransferStatusEnum("status").notNull().default("PENDING"),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
  },
  (t) => ({
    onePendingPerColoc: uniqueIndex("coloc_transfers_one_pending_uniq")
      .on(t.colocId)
      .where(sql`"status" = 'PENDING' AND "deleted_at" IS NULL`),
    idxTo: index("coloc_transfers_to_idx").on(t.toStudentId),
  }),
);

export type ColocTransfer = typeof colocTransfers.$inferSelect;
