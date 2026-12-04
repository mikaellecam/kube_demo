-- Cotisations produced no treasury record at all: `cotisants` had no amount,
-- nothing computed cotisation revenue, and the Bilan never saw a euro of it.
--
-- This adds the money, and the batching that keeps compta détaillée readable:
-- one ledger line per (payment date, payment method), because a day's takings
-- mix cash (which goes to the caisse) with card/SumUp (which arrives as a bank
-- payout). A single mixed line could never be reconciled against the statement.

-- ── Prices ──────────────────────────────────────────────────────────────────
-- Singleton, because the price has never varied by mandate. History is
-- protected by snapshotting the amount onto each cotisation at creation, not by
-- this row, so a future price change cannot restate past cotisations.
ALTER TABLE "app_settings" ADD COLUMN IF NOT EXISTS "cotisation_price_full" numeric(10,2);
ALTER TABLE "app_settings" ADD COLUMN IF NOT EXISTS "cotisation_price_demi" numeric(10,2);
UPDATE "app_settings"
SET "cotisation_price_full" = COALESCE("cotisation_price_full", 20.00),
    "cotisation_price_demi" = COALESCE("cotisation_price_demi", 10.00);

-- Which caisse receives cash cotisations. NULL means "not configured": the
-- compta line is still created and the dashboard asks a human to record the
-- caisse movement, rather than the server guessing a register.
ALTER TABLE "app_settings" ADD COLUMN IF NOT EXISTS "cotisation_cash_register_id" uuid;
DO $$ BEGIN
  ALTER TABLE "app_settings" ADD CONSTRAINT "app_settings_cotisation_register_fk"
    FOREIGN KEY ("cotisation_cash_register_id") REFERENCES "cash_registers"("id") ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

--> statement-breakpoint

-- ── Amount on each cotisation ───────────────────────────────────────────────
-- Added WITHOUT a default: Postgres 11+ writes an ADD COLUMN default into every
-- existing row, and the backfill below is deliberately type-aware rather than
-- one flat value.
ALTER TABLE "cotisants" ADD COLUMN IF NOT EXISTS "amount" numeric(10,2);

-- Backfill. Confirmed by the BDE that the price has always been 20 EUR full /
-- 10 EUR demi, so this is accurate rather than an assumption. Rows with a NULL
-- `cotisation_type` are treated as FULL, which is the overwhelming majority and
-- the only defensible reading of an unset type.
UPDATE "cotisants"
SET "amount" = CASE WHEN "cotisation_type" = 'DEMI' THEN 10.00 ELSE 20.00 END
WHERE "amount" IS NULL;

--> statement-breakpoint

-- ── Batches ─────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS "cotisation_batches" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "deleted_at" timestamp with time zone,
  -- The calendar day the money came in, in Europe/Paris. `cotisants.paid_at` is
  -- a timestamptz and `transactions.date` is a date, so the zone is explicit
  -- everywhere or a 23:30 payment lands on tomorrow's batch.
  "batch_date" date NOT NULL,
  "payment_method" "cotisant_payment_method" NOT NULL,
  "transaction_id" uuid REFERENCES "transactions"("id") ON DELETE SET NULL,
  -- Set once the ledger line is verified or reconciled. From then on the batch
  -- is immutable: later payments open a new batch, and archived cotisations
  -- post a compensating expense instead of shrinking a reconciled entry.
  "locked_at" timestamp with time zone,
  "locked_reason" text
);

-- The load-bearing constraint. Exactly one OPEN batch per (day, method), so
-- locking a batch automatically opens the next one with no extra bookkeeping.
CREATE UNIQUE INDEX IF NOT EXISTS "cotisation_batches_open_uniq"
  ON "cotisation_batches" ("batch_date", "payment_method")
  WHERE "locked_at" IS NULL AND "deleted_at" IS NULL;

CREATE INDEX IF NOT EXISTS "cotisation_batches_transaction_idx"
  ON "cotisation_batches" ("transaction_id");

--> statement-breakpoint

ALTER TABLE "cotisants" ADD COLUMN IF NOT EXISTS "batch_id" uuid;
DO $$ BEGIN
  ALTER TABLE "cotisants" ADD CONSTRAINT "cotisants_batch_fk"
    FOREIGN KEY ("batch_id") REFERENCES "cotisation_batches"("id") ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- The drawer's join: "who paid in this batch".
CREATE INDEX IF NOT EXISTS "cotisants_batch_idx" ON "cotisants" ("batch_id");

--> statement-breakpoint

-- ── Idempotency for auto-created cash movements ─────────────────────────────
-- `cash_movements` had no source columns, so a retried listener would credit
-- the caisse twice. That is the one number checked against physical banknotes,
-- so it gets the same partial-unique treatment as `transactions_source_uniq`.
ALTER TABLE "cash_movements" ADD COLUMN IF NOT EXISTS "source_type" text;
ALTER TABLE "cash_movements" ADD COLUMN IF NOT EXISTS "source_id" uuid;

CREATE UNIQUE INDEX IF NOT EXISTS "cash_movements_source_uniq"
  ON "cash_movements" ("source_type", "source_id")
  WHERE "source_type" IS NOT NULL AND "source_id" IS NOT NULL AND "deleted_at" IS NULL;
