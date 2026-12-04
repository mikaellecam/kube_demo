import {
  pgTable,
  text,
  uuid,
  date,
  decimal,
  index,
  uniqueIndex,
  unique,
  foreignKey,
  timestamp,
} from "drizzle-orm/pg-core";
import { baseColumns } from "@common/database/base-columns";
import { organizations } from "@modules/organizations/entities/organization.schema";
import { sql } from "drizzle-orm";
import {
  transactions,
  transactionDirectionEnum,
  transactionStatusEnum,
} from "@modules/treasury/transactions/entities/transaction.schema";

export const bankEntries = pgTable(
  "bank_entries",
  {
    ...baseColumns,
    /** Whose bank account this statement line came off. See `transactions.ownerOrgId`. */
    ownerOrgId: uuid("owner_org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    date: date("date").notNull(),
    cashedDate: date("cashed_date"),
    label: text("label").notNull(), // Raw bank statement label
    direction: transactionDirectionEnum("direction").notNull(),
    amount: decimal("amount", { precision: 10, scale: 2 }).notNull(),
    /**
     * What the BANK called this movement, in the bank's own words: "Virement",
     * "Prélèvement", or null for the ones it labels with nothing at all (fees,
     * "RESULTAT ARRETE COMPTE").
     *
     * Deliberately NOT `payment_method`, which this column replaced in migration
     * 0097. That enum means "how a student paid the BDE" and is shared with
     * `transactions`; a bank operation type is a different vocabulary, and
     * mapping a prélèvement onto the nearest student payment method writes a
     * value that is simply untrue. Text rather than an enum because the LCL
     * LAYOUT is fixed while the set of words in its type column is not.
     */
    operationType: text("operation_type"),
    status: transactionStatusEnum("status").notNull().default("PENDING"),
    remarks: text("remarks"),
    /**
     * Identifies one line of one imported statement, derived from the raw CSV
     * line BEFORE any correction made in the import preview, so that fixing a
     * label does not make a re-import of the same file look like new money.
     *
     * NULL means "not deduplicated": hand-typed entries, and lines the treasurer
     * forced through despite the "déjà importé" warning because the bank really
     * did debit the same amount twice the same day with the same wording.
     */
    importFingerprint: text("import_fingerprint"),
    /** Groups the lines that arrived together, so one wrong file is one undo. */
    importBatchId: uuid("import_batch_id"),
    /**
     * Authorship, added in migration 0099 and backfilled from `audit_logs`.
     * Both nullable: imported lines have no author beyond the importer, and
     * rows older than the audit log have nothing to prove.
     */
    createdBy: text("created_by"),
    updatedBy: text("updated_by"),
  },
  (table) => ({
    idxOwnerDate: index("bank_entries_owner_date_idx").on(table.ownerOrgId, table.date),
    // Referenced by `reconciliations`' composite FK (migration 0093). `id` is
    // already the primary key, so this adds nothing semantically; it exists so
    // that (id, owner_org_id) is a referenceable key.
    uniqIdOwner: unique("bank_entries_id_owner_uniq").on(table.id, table.ownerOrgId),
    idxDate: index("bank_entries_date_idx").on(table.date),
    idxStatusDate: index("bank_entries_status_date_idx").on(table.status, table.date),
    /**
     * The concurrency backstop, NOT the duplicate detector. Detection is a value
     * match in the service, because it also has to catch the rows the treasurer
     * typed by hand before the import existed, and those carry no fingerprint.
     */
    uniqImportFingerprint: uniqueIndex("bank_entries_import_fingerprint_uniq")
      .on(table.ownerOrgId, table.importFingerprint)
      .where(sql`"import_fingerprint" IS NOT NULL AND "deleted_at" IS NULL`),
    idxImportBatch: index("bank_entries_import_batch_idx")
      .on(table.ownerOrgId, table.importBatchId)
      .where(sql`"import_batch_id" IS NOT NULL`),
  }),
);

/**
 * Opening balance and account metadata, ONE ROW PER SET OF BOOKS.
 *
 * This was a true singleton until migration 0092, enforced only in the service.
 * It is now keyed on `ownerOrgId` by a unique index, because an association
 * running its own books has its own bank account and its own opening balance.
 * The index is load-bearing rather than decorative: it is the `ON CONFLICT`
 * target that let the service drop a read-then-write whose UPDATE carried no
 * WHERE clause, which was correct for one row and catastrophic for two.
 */
export const bankAccountConfig = pgTable(
  "bank_account_config",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    /** Whose books this configuration belongs to. See `transactions.ownerOrgId`. */
    ownerOrgId: uuid("owner_org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    openingBalance: decimal("opening_balance", { precision: 10, scale: 2 }).notNull(),
    /** Business date of the opening balance, not a system timestamp. */
    openingDate: date("opening_date").notNull(),
    accountLabel: text("account_label").notNull(),
    // Nullable, not `baseColumns`: this row has nothing to soft-delete, and
    // rows predating migration 0070 have no provable date (see the audit-log
    // backfill there) so they stay NULL rather than claim one.
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow(),
  },
  (table) => ({
    uniqOwner: uniqueIndex("bank_account_config_owner_uniq").on(table.ownerOrgId),
  }),
);

/**
 * Many-to-many link between bank entries and analytical transactions.
 *
 * Both foreign keys are COMPOSITE, on (id, owner_org_id), which is what makes a
 * cross-books reconciliation a 23503 rather than something a reviewer has to
 * catch. Postgres cannot say "these two FKs must point at rows whose owner
 * agrees" any other way, and one real movement recorded in two sets of legal
 * accounts is the kind of error that looks correct from either side.
 *
 * Consequence to know before trying to remove it: a transaction's or bank
 * entry's `ownerOrgId` is immutable once reconciled. That is intended. Money
 * matched against a statement belongs to the accounts it was matched in; move
 * it with compensating entries, as the cotisation refund path does.
 */
/**
 * How close linked rows must come to the amount they explain before it counts
 * as settled. Both sides are two-decimal numbers reached by addition, so
 * equality is the wrong test.
 *
 * Lives next to the table rather than in a service because two modules now ask
 * the question from opposite ends: "is this bank movement explained?"
 * (`BankEntriesService`) and "is this ledger line already used up?"
 * (`TransactionsService.ledgerFilters`). The reconciliation drawer uses the
 * same figure client-side.
 */
export const RECONCILIATION_TOLERANCE = 0.005;

export const reconciliations = pgTable(
  "reconciliations",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    /**
     * The books both endpoints are on. The one owner column on a table that is
     * always reached by foreign key rather than queried on its own: it earns
     * the exception by being the pivot the composite keys hang off. No FK to
     * `organizations` of its own (migration 0093): both composite keys already
     * pin it to an owner that exists.
     */
    ownerOrgId: uuid("owner_org_id").notNull(),
    bankEntryId: uuid("bank_entry_id").notNull(),
    transactionId: uuid("transaction_id").notNull(),
    amount: decimal("amount", { precision: 10, scale: 2 }), // Partial match amount
    /**
     * When the treasurer matched this entry to this transaction.
     *
     * Nullable: rows created before migration 0070 are backfilled from
     * `audit_logs` where a record exists and stay NULL otherwise.
     *
     * Un-reconciling is still a hard DELETE, so "when was this undone" lives
     * only in the audit log. Deliberate: this is a link row between two
     * primary entities, not a primary entity itself.
     */
    reconciledAt: timestamp("reconciled_at", { withTimezone: true }).defaultNow(),
  },
  (table) => ({
    uniqEntryTx: uniqueIndex("reconciliations_entry_tx_uniq").on(
      table.bankEntryId,
      table.transactionId,
    ),
    idxEntry: index("reconciliations_entry_idx").on(table.bankEntryId),
    idxTx: index("reconciliations_tx_idx").on(table.transactionId),
    idxOwner: index("reconciliations_owner_idx").on(table.ownerOrgId),
    entryOwnerFk: foreignKey({
      name: "reconciliations_entry_owner_fk",
      columns: [table.bankEntryId, table.ownerOrgId],
      foreignColumns: [bankEntries.id, bankEntries.ownerOrgId],
    }).onDelete("cascade"),
    txOwnerFk: foreignKey({
      name: "reconciliations_tx_owner_fk",
      columns: [table.transactionId, table.ownerOrgId],
      foreignColumns: [transactions.id, transactions.ownerOrgId],
    }).onDelete("cascade"),
  }),
);

export type BankEntry = typeof bankEntries.$inferSelect;
export type NewBankEntry = typeof bankEntries.$inferInsert;
export type BankAccountConfig = typeof bankAccountConfig.$inferSelect;
export type Reconciliation = typeof reconciliations.$inferSelect;
export type NewReconciliation = typeof reconciliations.$inferInsert;
