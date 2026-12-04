import { index, pgTable, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { baseColumns } from "@common/database/base-columns";
import { permanenceSessions } from "@modules/permanences/entities/permanence.schema";
import { paymentMethodEnum, transactions } from "./transaction.schema";

/**
 * One compta détaillée line's worth of permanence payments.
 *
 * A session's takings mix cash (which goes to the caisse) with Lydia and SumUp
 * (which arrive as payouts), and `transactions.payment_method` is a single NOT
 * NULL enum, so one session produces one ledger line PER METHOD.
 *
 * This row exists only to give each of those lines its own `sourceId`, and that
 * is worth a table. `transactions_source_uniq` (migration 0028) is
 * `UNIQUE (source_type, source_id)` with NO `deleted_at` clause, so the obvious
 * shortcut, a method-suffixed source type keyed on the session id, burns its key
 * permanently the first time a treasurer archives an imported line: re-import
 * would raise 23505 forever with no recovery short of hand-written SQL.
 * `cotisation_batches` escapes that because locking mints a fresh batch row and
 * therefore a fresh key. Same escape hatch here, and it is what lets
 * `unwindImport` be a soft delete rather than a pile of compensating entries.
 *
 * No `lockedAt` counterpart: a permanence session is immutable once closed, so
 * nothing ever recomputes one of these lines and there is nothing to freeze.
 *
 * Owned by the transactions module. It is a ledger grouping, not a permanence
 * concept, which is why it lives here and not next to `permanence_sessions`.
 */
export const permanenceBatches = pgTable(
  "permanence_batches",
  {
    ...baseColumns,
    sessionId: uuid("session_id")
      .notNull()
      .references(() => permanenceSessions.id, { onDelete: "cascade" }),
    paymentMethod: paymentMethodEnum("payment_method").notNull(),
    /** The compta détaillée line this batch drives. */
    transactionId: uuid("transaction_id").references(() => transactions.id, {
      onDelete: "set null",
    }),
  },
  (t) => ({
    /**
     * One live batch per (session, method). Partial on `deleted_at` so an
     * unwound import frees the slot and a corrected session can be re-imported.
     */
    uniqLive: uniqueIndex("permanence_batches_session_method_uniq")
      .on(t.sessionId, t.paymentMethod)
      .where(sql`"deleted_at" IS NULL`),
    idxTransaction: index("permanence_batches_transaction_idx").on(t.transactionId),
  }),
);

export type PermanenceBatch = typeof permanenceBatches.$inferSelect;

/** `transactions.sourceType` for a permanence batch's ledger line. */
export const PERMANENCE_BATCH_SOURCE = "PERMANENCE_BATCH";
