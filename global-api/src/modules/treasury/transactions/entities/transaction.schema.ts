import {
  pgTable,
  text,
  uuid,
  date,
  decimal,
  boolean,
  pgEnum,
  index,
  unique,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { relations, sql } from "drizzle-orm";
import { baseColumns } from "@common/database/base-columns";
import { organizations } from "@modules/organizations/entities/organization.schema";
import { spendingEntities } from "@modules/organizations/entities/spending-entity.schema";

export const transactionDirectionEnum = pgEnum("transaction_direction", ["INCOME", "EXPENSE"]);

/**
 * Shared by `transactions`, `permanence_batches`, `treasury_requests` and the
 * permanence participants. Each surface offers its own subset: the permanence
 * sheet and the A&C income dialog hardcode shorter lists, and CARTE is still a
 * legal value that no form offers any more.
 *
 * Two of these are not channels at all, and the column is the discriminator the
 * whole module already uses to decide which side of the books a line lands on,
 * so they live here rather than in a second column that could disagree with it:
 *
 * - REEQUILIBRAGE is a treasurer squaring a discrepancy rather than money
 *   moving through a channel.
 * - DEPOT_ESPECES is cash physically deposited at, or drawn from, the LCL
 *   account. It is the ONLY value that puts a line on both sides at once, and
 *   it is stated from the bank's point of view: INCOME is a deposit (the
 *   statement gains, the caisse loses), EXPENSE is a retrait.
 *
 * A REEQUILIBRAGE line counts like any other in the Bilan and the summaries. A
 * DEPOT_ESPECES line is held out of both. See `isLedgerTransfer` in the DTO.
 */
export const paymentMethodEnum = pgEnum("payment_method", [
  "CARTE",
  "VIREMENT",
  "LYDIA",
  "SUMUP",
  "ESPECES",
  "REEQUILIBRAGE",
  "DEPOT_ESPECES",
]);

export const transactionStatusEnum = pgEnum("transaction_status", ["PENDING", "COMPLETED"]);

export const transactions = pgTable(
  "transactions",
  {
    ...baseColumns,
    /**
     * WHOSE BOOKS this row is in. The UMBRELLA org for the BDE's own ledger, an
     * ASSOCIATION for its own (an association is legally independent and banks
     * its own money, so the BDE ledger says nothing true about what it holds).
     *
     * Orthogonal to `spendingEntityId`, which stays WHAT the money was for. A
     * club's spend is `owner = UMBRELLA` with an entity parented to the club:
     * the BDE holds the money, the club is the analytic line. Reading one for
     * the other is the mistake this column exists to prevent.
     *
     * NOT NULL with no default on purpose: `$inferInsert` then requires it, so
     * a new insert site cannot compile without choosing a set of books.
     */
    ownerOrgId: uuid("owner_org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    date: date("date").notNull(),
    cashedDate: date("cashed_date"),
    /**
     * V1 reporting axis — the unit the Bilan, Mandate report and account
     * statements group by. Nullable to permit ledger rows not tied to a single
     * spend line (e.g. BDE-global movements).
     */
    spendingEntityId: uuid("spending_entity_id").references(() => spendingEntities.id, {
      onDelete: "set null",
    }),
    label: text("label").notNull(),
    direction: transactionDirectionEnum("direction").notNull(),
    amount: decimal("amount", { precision: 10, scale: 2 }).notNull(),
    paymentMethod: paymentMethodEnum("payment_method").notNull(),
    status: transactionStatusEnum("status").notNull().default("PENDING"),
    receiptReference: text("receipt_reference"),
    verified: boolean("verified").notNull().default(false),
    remarks: text("remarks"),
    eventId: uuid("event_id"), // V2: FK to events table
    sourceType: text("source_type"), // e.g., "EXPENSE_REPORT" when auto-created
    sourceId: uuid("source_id"),
    createdBy: text("created_by").notNull(),
    /** Last person to edit the row. NULL until someone does (migration 0099). */
    updatedBy: text("updated_by"),
  },
  (table) => ({
    idxOwnerDate: index("transactions_owner_date_idx").on(table.ownerOrgId, table.date),
    // Referenced by `reconciliations`' composite FK (migration 0093). `id` is
    // already the primary key, so this adds nothing semantically; it exists so
    // that (id, owner_org_id) is a referenceable key.
    uniqIdOwner: unique("transactions_id_owner_uniq").on(table.id, table.ownerOrgId),
    idxDate: index("transactions_date_idx").on(table.date),
    idxSpendingEntityDate: index("transactions_spending_entity_date_idx").on(
      table.spendingEntityId,
      table.date,
    ),
    // Idempotency for auto-created lines (migration 0028). No deleted_at clause:
    // an archived line keeps its key, see 0091.
    uniqSource: uniqueIndex("transactions_source_uniq")
      .on(table.sourceType, table.sourceId)
      .where(sql`"source_type" IS NOT NULL AND "source_id" IS NOT NULL`),
  }),
);

export const transactionAttachments = pgTable("transaction_attachments", {
  id: uuid("id").defaultRandom().primaryKey(),
  transactionId: uuid("transaction_id")
    .references(() => transactions.id)
    .notNull(),
  filename: text("filename").notNull(),
  mimeType: text("mime_type").notNull(),
  filePath: text("file_path").notNull(),
  createdAt: baseColumns.createdAt,
});

export const transactionsRelations = relations(transactions, ({ one, many }) => ({
  spendingEntity: one(spendingEntities, {
    fields: [transactions.spendingEntityId],
    references: [spendingEntities.id],
  }),
  attachments: many(transactionAttachments),
}));

export const transactionAttachmentsRelations = relations(transactionAttachments, ({ one }) => ({
  transaction: one(transactions, {
    fields: [transactionAttachments.transactionId],
    references: [transactions.id],
  }),
}));

export type Transaction = typeof transactions.$inferSelect;
export type NewTransaction = typeof transactions.$inferInsert;
export type TransactionAttachment = typeof transactionAttachments.$inferSelect;
