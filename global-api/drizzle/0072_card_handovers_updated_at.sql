-- `card_handovers` dates its business events (`reviewed_at`, `given_at`) but
-- had no `updated_at`, so its three state transitions were undated as mutations.
--
-- Backfilled from the most recent transition that is known to have happened,
-- falling back to creation for a request nobody has touched yet. No `deleted_at`
-- here: a card handover is never deleted, it is refused.
ALTER TABLE "card_handovers" ADD COLUMN IF NOT EXISTS "updated_at" timestamp with time zone;
UPDATE "card_handovers"
SET "updated_at" = COALESCE("given_at", "reviewed_at", "created_at")
WHERE "updated_at" IS NULL;
ALTER TABLE "card_handovers" ALTER COLUMN "updated_at" SET DEFAULT now();
ALTER TABLE "card_handovers" ALTER COLUMN "updated_at" SET NOT NULL;
