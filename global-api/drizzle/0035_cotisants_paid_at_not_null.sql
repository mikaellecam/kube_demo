-- Cotisation model cleanup: a cotisant row IS a recorded payment.
-- Two states only (row exists = paid / no row = not paid) — the "pending"
-- state (paid_at NULL) is retired. Backfill the few rows created before the
-- create endpoint stamped paid_at, then lock the column down.
UPDATE "cotisants" SET "paid_at" = "created_at" WHERE "paid_at" IS NULL;--> statement-breakpoint
ALTER TABLE "cotisants" ALTER COLUMN "paid_at" SET DEFAULT now();--> statement-breakpoint
ALTER TABLE "cotisants" ALTER COLUMN "paid_at" SET NOT NULL;
