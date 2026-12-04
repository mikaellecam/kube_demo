import { pgTable, pgEnum, text, uuid, date, decimal, index, timestamp } from "drizzle-orm/pg-core";
import { baseColumns } from "@common/database/base-columns";
import { organizations } from "@modules/organizations/entities/organization.schema";
import { spendingEntities } from "@modules/organizations/entities/spending-entity.schema";
import {
  transactions,
  paymentMethodEnum,
} from "@modules/treasury/transactions/entities/transaction.schema";

/**
 * What an A&C is asking the treasurer for.
 *  - INCOME_DECLARATION: "we already received this money" — on approval it
 *    becomes a real INCOME transaction in the ledger. The only kind still
 *    created.
 *  - SPEND_REQUEST: LEGACY. "may we spend this", asked before the fact. Almost
 *    nobody ever did: someone pays and claims it back through an NDF, so the
 *    flow was removed. The value stays for the rows already in the table.
 */
export const treasuryRequestKindEnum = pgEnum("treasury_request_kind", [
  "INCOME_DECLARATION",
  "SPEND_REQUEST",
]);

/**
 * Lifecycle. `CANCELLED` is the author withdrawing their own request before
 * review — distinct from `REJECTED` so the queue's history doesn't read as if
 * the treasurer turned down something nobody asked for any more.
 */
export const treasuryRequestStatusEnum = pgEnum("treasury_request_status", [
  "SUBMITTED",
  "APPROVED",
  "REJECTED",
  "CANCELLED",
]);

/**
 * An A&C's request to the BDE treasury — the write half of the A&C treasury
 * space (the read half is `modules/treasury/my-org`).
 *
 * `orgId` is stamped from the session at submission and never accepted from the
 * client, exactly as `expense_reports.submittedForOrgId` is for A&C accounts.
 * So is `kind`. Amounts follow the module rule: always positive.
 */
export const treasuryRequests = pgTable(
  "treasury_requests",
  {
    ...baseColumns,
    kind: treasuryRequestKindEnum("kind").notNull(),
    status: treasuryRequestStatusEnum("status").notNull().default("SUBMITTED"),
    /** The requesting A&C. Server-stamped from the session. */
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    /** Which of the org's lines this concerns (an event, the org itself…). */
    spendingEntityId: uuid("spending_entity_id").references(() => spendingEntities.id, {
      onDelete: "set null",
    }),
    label: text("label").notNull(),
    description: text("description"),
    amount: decimal("amount", { precision: 10, scale: 2 }).notNull(),
    /** Date the money was received (planned date, on legacy SPEND_REQUESTs). */
    occurredOn: date("occurred_on").notNull(),
    /** How the money came in. Only meaningful for INCOME_DECLARATION. */
    paymentMethod: paymentMethodEnum("payment_method"),
    submittedBy: text("submitted_by").notNull(),
    reviewedBy: text("reviewed_by"),
    reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
    rejectionReason: text("rejection_reason"),
    /** INCOME_DECLARATION only: the ledger row created on approval. */
    transactionId: uuid("transaction_id").references(() => transactions.id, {
      onDelete: "set null",
    }),
  },
  (t) => ({
    // The A&C's own list and the per-org pending count both filter on (org, status).
    idxOrgStatus: index("treasury_requests_org_status_idx").on(t.orgId, t.status, t.deletedAt),
    // The treasurer's review queue.
    idxStatus: index("treasury_requests_status_idx").on(t.status, t.createdAt),
  }),
);

export type TreasuryRequest = typeof treasuryRequests.$inferSelect;
export type NewTreasuryRequest = typeof treasuryRequests.$inferInsert;
