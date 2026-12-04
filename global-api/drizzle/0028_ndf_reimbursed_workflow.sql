-- Sprint 5 — NDF reimbursement workflow.
--
-- Adds the columns that turn the V0 `reimbursed` boolean into a real lifecycle
-- step: timestamp + link to the auto-EXPENSE transaction created on approval.
-- The unique partial index on `transactions(source_type, source_id)` makes the
-- approval-event listener safely idempotent — re-firing the event never
-- creates a second auto-transaction.

ALTER TABLE "expense_reports"
  ADD COLUMN IF NOT EXISTS "reimbursed_at" timestamp with time zone;--> statement-breakpoint

ALTER TABLE "expense_reports"
  ADD COLUMN IF NOT EXISTS "reimbursement_transaction_id" uuid
    REFERENCES "transactions"("id") ON DELETE SET NULL;--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "expense_reports_reimbursed_idx"
  ON "expense_reports" ("reimbursed", "reimbursed_at");--> statement-breakpoint

-- Idempotency for auto-created transactions. We can't UNIQUE on (text, uuid)
-- where text is NULL for plenty of rows; the partial index handles it.
CREATE UNIQUE INDEX IF NOT EXISTS "transactions_source_uniq"
  ON "transactions" ("source_type", "source_id")
  WHERE "source_type" IS NOT NULL AND "source_id" IS NOT NULL;
