/**
 * Cross-domain treasury event constants and payload contracts.
 *
 * Used with `@nestjs/event-emitter`. Owning module emits via EventEmitter2;
 * listening module declares `@OnEvent(TREASURY_EXPENSE_REPORT_APPROVED)`.
 *
 * Sprint 5 wires NDF approval to `treasury.expense-report.approved`. Sprint 2
 * ships the constants and the listener shim so the wiring point is stable
 * before the emit is added.
 */

export const TREASURY_EXPENSE_REPORT_APPROVED = "treasury.expense-report.approved" as const;
export const TREASURY_EXPENSE_REPORT_REIMBURSED = "treasury.expense-report.reimbursed" as const;
/**
 * A cotisation was recorded. Consumed by TransactionsModule, which rolls it into
 * the open compta détaillée batch for that (payment date, payment method).
 */
export const TREASURY_COTISATION_PAID = "treasury.cotisation.paid" as const;
/** A cotisation was archived: its batch shrinks, or is compensated if locked. */
export const TREASURY_COTISATION_ARCHIVED = "treasury.cotisation.archived" as const;

/**
 * A&C treasury requests (income declarations / spend requests). Submitted fires
 * the treasurer's queue notification; approved is consumed by TransactionsModule
 * (income only — an approved spend request moves no money) and by notifications.
 */
export const TREASURY_REQUEST_SUBMITTED = "treasury.request.submitted" as const;
export const TREASURY_REQUEST_APPROVED = "treasury.request.approved" as const;
export const TREASURY_REQUEST_REJECTED = "treasury.request.rejected" as const;

export interface TreasuryRequestEventPayload {
  requestId: string;
  /** TreasuryRequestKind — "INCOME_DECLARATION" | "SPEND_REQUEST". */
  kind: string;
  orgId: string;
  /** Resolved at emit time for the notification body. */
  orgName: string | null;
  label: string;
  amount: number;
  spendingEntityId: string | null;
  /** Date received (income) or planned (spend), as YYYY-MM-DD. */
  occurredOn: string;
  /** Payment method for an income declaration; null for a spend request. */
  paymentMethod: string | null;
  /** Submitter (on submitted) or reviewer (on approved/rejected). */
  actorUserId: string;
  /** Set only on the rejected event. */
  rejectionReason?: string | null;
}

export interface ExpenseReportApprovedPayload {
  ndfId: string;
  ndfNumber: string;
  amount: number;
  submittedForOrgId: string | null;
  /**
   * The spending entity the NDF was charged to, which the mirrored EXPENSE
   * inherits so the Bilan attributes it to the right line. NULL on NDFs
   * predating migration 0109; the listener then falls back to the charged org's
   * ORG_LINE, as it always did.
   */
  spendingEntityId: string | null;
  /**
   * Whose books reimburse it, and therefore which ledger the mirrored EXPENSE
   * belongs on. Distinct from the two fields above, which say what the cost was
   * FOR: for a club they differ, because the BDE pays for a cost that is the
   * club's.
   */
  ownerOrgId: string;
  claimantFullName: string;
  approvedAt: Date;
  /** User id of the approving treasurer (treasury-WRITE holder, or BDI via bypass). */
  approvedBy: string;
}

export interface ExpenseReportReimbursedPayload {
  ndfId: string;
  ndfNumber: string;
  reimbursedAt: Date;
}

export interface CotisationPaidPayload {
  cotisantId: string;
  studentId: string | null;
  mandateYear: string;
  paidAt: Date;
  /** Snapshotted price, as a decimal string. Null only for legacy rows. */
  amount: string | null;
  /** Drives which batch this rolls into; null payments cannot be batched. */
  paymentMethod: string | null;
  cotisationType: string | null;
  transactionId: string | null;
}

/**
 * Archiving carries the batch it belonged to, so the listener never has to
 * re-derive the batch key from a `paidAt` that may since have been edited.
 */
export interface CotisationArchivedPayload {
  /**
   * The cotisation, or for a demi-to-full top-up the upgrade row. Only keys the
   * compensating expense, which is one per payment.
   */
  cotisantId: string;
  batchId: string | null;
  amount: string | null;
  /** Shown on the compensating expense when the batch is already locked. */
  claimantLabel: string;
}
