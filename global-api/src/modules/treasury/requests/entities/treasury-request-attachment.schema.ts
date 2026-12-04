import { pgTable, text, uuid, integer, timestamp, index } from "drizzle-orm/pg-core";
import { treasuryRequests } from "./treasury-request.schema";

/**
 * Supporting documents on an A&C treasury request — a devis or an order form on
 * a spend request, a receipt or a bank slip on an income declaration.
 *
 * Mirrors `expense_report_attachments` (same slot/filename/mimeType/filePath
 * shape, same 5-file ceiling, same `uploads/<bucket>/<id>/` layout) so the two
 * money-with-paperwork flows stay recognisably the same thing.
 *
 * Files are attached at submission only. There is no add-later endpoint: a
 * request under review must not change underneath the treasurer deciding on it.
 */
export const treasuryRequestAttachments = pgTable(
  "treasury_request_attachments",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    treasuryRequestId: uuid("treasury_request_id")
      .references(() => treasuryRequests.id)
      .notNull(),
    /** 1-5, in upload order. */
    slot: integer("slot").notNull(),
    filename: text("filename").notNull(),
    mimeType: text("mime_type").notNull(),
    filePath: text("file_path").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => ({
    idxRequest: index("treasury_request_attachments_request_idx").on(t.treasuryRequestId, t.slot),
  }),
);

export type TreasuryRequestAttachment = typeof treasuryRequestAttachments.$inferSelect;
