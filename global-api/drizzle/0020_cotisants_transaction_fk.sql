-- Promote cotisants.paid_via_transaction_id from a bare uuid to a real FK
-- now that the transactions table is in active use. ON DELETE SET NULL keeps
-- cotisation records intact if a transaction is later removed (audit-safe).

ALTER TABLE "cotisants"
  ADD CONSTRAINT "cotisants_paid_via_transaction_id_fkey"
  FOREIGN KEY ("paid_via_transaction_id")
  REFERENCES "transactions"("id")
  ON DELETE SET NULL;
