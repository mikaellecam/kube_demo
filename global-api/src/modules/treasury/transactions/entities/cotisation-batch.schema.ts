import { pgTable, text, uuid, date, timestamp, index, uniqueIndex } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { baseColumns } from "@common/database/base-columns";
import { cotisantPaymentMethodEnum } from "@modules/cotisants/entities/cotisant.schema";
import { transactions } from "./transaction.schema";

/**
 * One compta détaillée line's worth of cotisations.
 *
 * A cotisation is 20 EUR, and one ledger line each would drown the ledger on a
 * stand day. They are grouped by **(payment date, payment method)** rather than
 * by date alone: a day's takings mix cash (which goes to the caisse) with
 * card/SumUp (which arrives as a bank payout), and a single mixed line could
 * never be reconciled against the LCL statement.
 *
 * Owned by the transactions module, which is the only writer of a batch's
 * amount. `CotisantsService` only emits events.
 */
export const cotisationBatches = pgTable(
  "cotisation_batches",
  {
    ...baseColumns,
    /**
     * The calendar day the money came in, in Europe/Paris.
     *
     * `cotisants.paidAt` is a `timestamptz` and `transactions.date` is a bare
     * `date`, so the zone is stated explicitly wherever this is derived. Without
     * it a 23:30 payment lands on tomorrow's batch and never matches the bank.
     */
    batchDate: date("batch_date").notNull(),
    paymentMethod: cotisantPaymentMethodEnum("payment_method").notNull(),
    /** The compta détaillée line this batch drives. */
    transactionId: uuid("transaction_id").references(() => transactions.id, {
      onDelete: "set null",
    }),
    /**
     * Set once the ledger line is verified or reconciled, after which the batch
     * is immutable: a later payment opens a NEW batch for the same day and
     * method, and an archived cotisation posts a compensating expense rather
     * than shrinking an entry the treasurer has already ticked off.
     */
    lockedAt: timestamp("locked_at", { withTimezone: true }),
    lockedReason: text("locked_reason"),
  },
  (table) => ({
    /**
     * The load-bearing constraint: exactly one OPEN batch per (day, method).
     * Locking a batch frees the slot, so the "open the next one" behaviour needs
     * no extra bookkeeping.
     */
    uniqOpen: uniqueIndex("cotisation_batches_open_uniq")
      .on(table.batchDate, table.paymentMethod)
      .where(sql`"locked_at" IS NULL AND "deleted_at" IS NULL`),
    idxTransaction: index("cotisation_batches_transaction_idx").on(table.transactionId),
  }),
);

export type CotisationBatch = typeof cotisationBatches.$inferSelect;

/** `transactions.sourceType` for a batch's ledger line. */
export const COTISATION_BATCH_SOURCE = "COTISATION_BATCH";
/**
 * `transactions.sourceType` for the compensating expense posted when a
 * cotisation is archived out of an already-locked batch.
 */
export const COTISATION_REFUND_SOURCE = "COTISATION_REFUND";
