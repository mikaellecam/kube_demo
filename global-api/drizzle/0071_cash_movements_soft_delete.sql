-- `cash_movements` was the only treasury table that HARD deleted: a mistyped
-- caisse movement vanished from the ledger entirely, leaving no row and
-- therefore no date. That is the sharpest form of "some entries are not dated",
-- and it also violates the rule in CLAUDE.md that records are never physically
-- deleted.
--
-- This aligns the table with `baseColumns` (minus `id`, which already exists).
-- It MUST ship together with the service change that replaces the DELETE with a
-- soft delete, and with the read queries that now have to exclude archived rows.

-- Backfilled from `created_at`, which is correct rather than fabricated: an
-- unmodified row's last-modified time IS its creation time.
ALTER TABLE "cash_movements" ADD COLUMN IF NOT EXISTS "updated_at" timestamp with time zone;
UPDATE "cash_movements" SET "updated_at" = "created_at" WHERE "updated_at" IS NULL;
ALTER TABLE "cash_movements" ALTER COLUMN "updated_at" SET DEFAULT now();
ALTER TABLE "cash_movements" ALTER COLUMN "updated_at" SET NOT NULL;

ALTER TABLE "cash_movements" ADD COLUMN IF NOT EXISTS "deleted_at" timestamp with time zone;

-- Every read path filters on `deleted_at IS NULL`, and the register list and
-- running balance both scan by register + date. There are no unique indexes on
-- this table, so no partial-unique rework is needed.
CREATE INDEX IF NOT EXISTS "cash_movements_live_register_date_idx"
  ON "cash_movements" ("cash_register_id", "date")
  WHERE "deleted_at" IS NULL;
