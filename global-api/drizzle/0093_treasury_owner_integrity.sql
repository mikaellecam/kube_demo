-- Make a cross-books reconciliation impossible in the database, not just in the
-- service.
--
-- Migration 0092 gave transactions and bank_entries an owner. A reconciliation
-- links one of each, and nothing so far stops it linking an association's bank
-- line to a transaction on the BDE's ledger. That is not a permissions slip, it
-- is one real movement recorded in two separate sets of legal accounts, and it
-- is the kind of error that survives into a filing because both sides look
-- individually correct.
--
-- The application already refuses it: `ReconciliationsService.create` looks both
-- endpoints up under the same `TreasuryScope`, so a row on other books simply
-- does not resolve. That check is necessary but not sufficient. Three services
-- read this table, the delete path used to take a bare id, and a future caller
-- will eventually write the insert by hand. So the rule goes in the schema.
--
-- Postgres cannot express "these two foreign keys must point at rows whose
-- owner_org_id agree" directly. A composite foreign key does it exactly: carry
-- the owner on the link row itself, and make each FK reference (id, owner_org_id)
-- on its parent. A mismatched pair is then a 23503 from the driver rather than
-- something a reviewer has to notice.
--
-- SIDE EFFECT, deliberate, and the reason this comment is long: once a
-- transaction or bank entry is reconciled, its `owner_org_id` can no longer be
-- changed, because the composite FK pins it. That is correct. Money that has
-- been matched against a bank statement belongs to the accounts it was matched
-- in, and moving it afterwards would silently unbalance both sides. Whoever
-- next wants to "fix" the immutability should move the money with a pair of
-- compensating entries, the way the cotisation refund path already does.

-- ── the referenced keys ─────────────────────────────────────
-- A composite FK needs a matching unique constraint on the parent. `id` is
-- already the primary key, so these add nothing semantically and cost one index
-- each; they exist purely so (id, owner_org_id) is referenceable.
ALTER TABLE "transactions"
  ADD CONSTRAINT "transactions_id_owner_uniq" UNIQUE ("id", "owner_org_id");--> statement-breakpoint

ALTER TABLE "bank_entries"
  ADD CONSTRAINT "bank_entries_id_owner_uniq" UNIQUE ("id", "owner_org_id");--> statement-breakpoint

-- ── reconciliations.owner_org_id ────────────────────────────
-- The one place an owner column sits on a table that is reached by foreign key
-- rather than queried directly. It earns the exception by being the pivot the
-- composite keys hang off, and it is never used as a filter in its own right.
ALTER TABLE "reconciliations" ADD COLUMN IF NOT EXISTS "owner_org_id" uuid;--> statement-breakpoint

-- Backfilled from the bank entry. Taking it from either side is equivalent for
-- existing rows: before today every row in both tables was the BDE's.
UPDATE "reconciliations" r
  SET "owner_org_id" = b."owner_org_id"
  FROM "bank_entries" b
  WHERE b."id" = r."bank_entry_id" AND r."owner_org_id" IS NULL;--> statement-breakpoint

-- A reconciliation whose bank entry has been hard-deleted cannot exist: the FK
-- is ON DELETE CASCADE. So an unfilled row here would mean the backfill above
-- missed something, and failing loudly is the right outcome.
ALTER TABLE "reconciliations" ALTER COLUMN "owner_org_id" SET NOT NULL;--> statement-breakpoint

-- ── swap the single-column FKs for composite ones ───────────
-- Both old constraints must go. Leaving them would give each parent two cascade
-- paths to the same child, which Postgres permits and which makes the delete
-- behaviour depend on constraint ordering.
ALTER TABLE "reconciliations"
  DROP CONSTRAINT IF EXISTS "reconciliations_bank_entry_id_bank_entries_id_fk";--> statement-breakpoint

ALTER TABLE "reconciliations"
  DROP CONSTRAINT IF EXISTS "reconciliations_transaction_id_transactions_id_fk";--> statement-breakpoint

ALTER TABLE "reconciliations"
  ADD CONSTRAINT "reconciliations_entry_owner_fk"
  FOREIGN KEY ("bank_entry_id", "owner_org_id")
  REFERENCES "bank_entries" ("id", "owner_org_id") ON DELETE CASCADE;--> statement-breakpoint

ALTER TABLE "reconciliations"
  ADD CONSTRAINT "reconciliations_tx_owner_fk"
  FOREIGN KEY ("transaction_id", "owner_org_id")
  REFERENCES "transactions" ("id", "owner_org_id") ON DELETE CASCADE;--> statement-breakpoint

-- The delete path scopes through this instead of joining back to bank_entries.
CREATE INDEX IF NOT EXISTS "reconciliations_owner_idx"
  ON "reconciliations" ("owner_org_id");
