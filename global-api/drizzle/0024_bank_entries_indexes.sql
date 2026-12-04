-- Sprint 3 — bank_entries indexes for the list-by-date + status-filter cases,
-- and a unique index on reconciliations to prevent double-linking the same
-- (bank_entry, transaction) pair. ON DELETE CASCADE on both FKs so removing
-- a bank entry or transaction cleans up the link rows automatically.

CREATE INDEX IF NOT EXISTS "bank_entries_date_idx"
  ON "bank_entries" ("date");--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "bank_entries_status_date_idx"
  ON "bank_entries" ("status", "date");--> statement-breakpoint

-- Replace the existing reconciliations FKs with ON DELETE CASCADE.
ALTER TABLE "reconciliations"
  DROP CONSTRAINT IF EXISTS "reconciliations_bank_entry_id_bank_entries_id_fk";--> statement-breakpoint

ALTER TABLE "reconciliations"
  ADD CONSTRAINT "reconciliations_bank_entry_id_bank_entries_id_fk"
  FOREIGN KEY ("bank_entry_id") REFERENCES "bank_entries"("id") ON DELETE CASCADE;--> statement-breakpoint

ALTER TABLE "reconciliations"
  DROP CONSTRAINT IF EXISTS "reconciliations_transaction_id_transactions_id_fk";--> statement-breakpoint

ALTER TABLE "reconciliations"
  ADD CONSTRAINT "reconciliations_transaction_id_transactions_id_fk"
  FOREIGN KEY ("transaction_id") REFERENCES "transactions"("id") ON DELETE CASCADE;--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS "reconciliations_entry_tx_uniq"
  ON "reconciliations" ("bank_entry_id", "transaction_id");--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "reconciliations_entry_idx"
  ON "reconciliations" ("bank_entry_id");--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "reconciliations_tx_idx"
  ON "reconciliations" ("transaction_id");
