import {
  pgTable,
  text,
  uuid,
  decimal,
  boolean,
  timestamp,
  integer,
  pgEnum,
  index,
  unique,
} from "drizzle-orm/pg-core";
import { relations } from "drizzle-orm";
import { baseColumns } from "@common/database/base-columns";
import { organizations } from "@modules/organizations/entities/organization.schema";
import { transactions } from "@modules/treasury/transactions/entities/transaction.schema";
import { spendingEntities } from "@modules/organizations/entities/spending-entity.schema";

export const expenseReportStatusEnum = pgEnum("expense_report_status", [
  "SUBMITTED",
  "APPROVED",
  "REJECTED",
]);

export const expenseReports = pgTable(
  "expense_reports",
  {
    ...baseColumns,
    /**
     * WHOSE BOOKS reimburse this, and therefore who numbers it.
     *
     * Distinct from `submittedForOrgId` below, which is who the COST is charged
     * to. For a club the two differ: the cost is the club's, the money is the
     * BDE's. They coincide only for an association, which pays its own.
     */
    ownerOrgId: uuid("owner_org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    /** NDF-0001, NDF-0002, ... Unique PER OWNER, not globally: see migration 0095. */
    number: text("number").notNull(),
    title: text("title").notNull(),
    amount: decimal("amount", { precision: 10, scale: 2 }).notNull(),
    claimantLastName: text("claimant_last_name").notNull(),
    claimantFirstName: text("claimant_first_name").notNull(),
    address: text("address").notNull(),
    postalCode: text("postal_code").notNull(),
    city: text("city").notNull(),
    iban: text("iban"),
    status: expenseReportStatusEnum("status").notNull().default("SUBMITTED"),
    reimbursed: boolean("reimbursed").notNull().default(false),
    /** When the treasurer flips reimbursed=true. */
    reimbursedAt: timestamp("reimbursed_at", { withTimezone: true }),
    /** Link to the auto-EXPENSE transaction created by the approval event. */
    reimbursementTransactionId: uuid("reimbursement_transaction_id").references(
      () => transactions.id,
      { onDelete: "set null" },
    ),
    submittedBy: text("submitted_by").notNull(),
    /**
     * Org the expense is charged to. DERIVED, not chosen: it is the
     * `parentOrgId` of `spendingEntityId` below, resolved server-side at
     * submission. Kept as its own column because it is what the A&C list
     * scoping, the visibility check and `booksForOrg` all read, and because
     * pre-0109 rows have an org but no entity.
     */
    submittedForOrgId: uuid("submitted_for_org_id").references(() => organizations.id),
    /**
     * WHAT the money was for — the analytic line the Bilan groups by, and the
     * one the auto-EXPENSE transaction inherits on approval.
     *
     * Finer than `submittedForOrgId`, which only reaches the org: a BDE cost
     * lands on a pôle's line or an event's rather than on "the BDE". Required
     * on every new NDF; NULL only on rows predating migration 0109.
     */
    spendingEntityId: uuid("spending_entity_id").references(() => spendingEntities.id, {
      onDelete: "restrict",
    }),
    reviewedBy: text("reviewed_by"),
    reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
    rejectionReason: text("rejection_reason"),
    /**
     * Filed away from the treasurer's queue, nothing more. Not `deletedAt`: the
     * row stays in every total, export and ledger link for the ten-year
     * retention, and the claimant and the charged A&C still see it. Only a
     * settled NDF (refused, or paid) may carry it.
     */
    archivedAt: timestamp("archived_at", { withTimezone: true }),
  },
  (table) => ({
    idxReimbursed: index("expense_reports_reimbursed_idx").on(table.reimbursed, table.reimbursedAt),
    idxOwner: index("expense_reports_owner_idx").on(table.ownerOrgId),
    idxSpendingEntity: index("expense_reports_spending_entity_idx").on(table.spendingEntityId),
    uniqOwnerNumber: unique("expense_reports_owner_number_uniq").on(table.ownerOrgId, table.number),
  }),
);

export type ExpenseReport = typeof expenseReports.$inferSelect;
export type NewExpenseReport = typeof expenseReports.$inferInsert;
export type ExpenseReportAttachment = typeof expenseReportAttachments.$inferSelect;
export type ReimbursementOrder = typeof reimbursementOrders.$inferSelect;

export const expenseReportAttachments = pgTable("expense_report_attachments", {
  id: uuid("id").defaultRandom().primaryKey(),
  expenseReportId: uuid("expense_report_id")
    .references(() => expenseReports.id)
    .notNull(),
  slot: integer("slot").notNull(), // 1-5, matches Justificatif 1-5
  filename: text("filename").notNull(),
  mimeType: text("mime_type").notNull(),
  filePath: text("file_path").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

export const reimbursementOrders = pgTable(
  "reimbursement_orders",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    /** Copied from the parent NDF, so the two cannot disagree about who paid. */
    ownerOrgId: uuid("owner_org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    /** ODR-0001, ODR-0002, ... Unique PER OWNER: an association's accountant
     * expects a continuous sequence for THAT legal entity. */
    number: text("number").notNull(),
    expenseReportId: uuid("expense_report_id")
      .references(() => expenseReports.id)
      .notNull(),
    pdfPath: text("pdf_path").notNull(),
    generatedAt: timestamp("generated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    uniqOwnerNumber: unique("reimbursement_orders_owner_number_uniq").on(
      table.ownerOrgId,
      table.number,
    ),
  }),
);

export const expenseReportsRelations = relations(expenseReports, ({ many, one }) => ({
  attachments: many(expenseReportAttachments),
  reimbursementOrder: one(reimbursementOrders, {
    fields: [expenseReports.id],
    references: [reimbursementOrders.expenseReportId],
  }),
  reimbursementTransaction: one(transactions, {
    fields: [expenseReports.reimbursementTransactionId],
    references: [transactions.id],
  }),
}));

export const expenseReportAttachmentsRelations = relations(expenseReportAttachments, ({ one }) => ({
  expenseReport: one(expenseReports, {
    fields: [expenseReportAttachments.expenseReportId],
    references: [expenseReports.id],
  }),
}));
