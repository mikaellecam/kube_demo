-- Card handover status workflow.
--
-- V0 treated every submission as "I have the card now". V1 introduces a
-- request → validate → give lifecycle managed by the treasurer. Existing rows
-- are backfilled to status='GIVEN' so the current holder query keeps working,
-- and submitted_by is set to a sentinel so they don't surface in any
-- particular user's /card "mine" view.

DO $$ BEGIN
  CREATE TYPE "public"."card_handover_status" AS ENUM (
    'REQUESTED', 'VALIDATED', 'GIVEN', 'REFUSED'
  );
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint

ALTER TABLE "card_handovers"
  ADD COLUMN IF NOT EXISTS "status" "public"."card_handover_status"
    NOT NULL DEFAULT 'REQUESTED';--> statement-breakpoint

ALTER TABLE "card_handovers"
  ADD COLUMN IF NOT EXISTS "submitted_by" text;--> statement-breakpoint

ALTER TABLE "card_handovers"
  ADD COLUMN IF NOT EXISTS "reviewed_by" text;--> statement-breakpoint

ALTER TABLE "card_handovers"
  ADD COLUMN IF NOT EXISTS "reviewed_at" timestamp with time zone;--> statement-breakpoint

ALTER TABLE "card_handovers"
  ADD COLUMN IF NOT EXISTS "refused_reason" text;--> statement-breakpoint

ALTER TABLE "card_handovers"
  ADD COLUMN IF NOT EXISTS "given_at" timestamp with time zone;--> statement-breakpoint

-- Backfill: existing rows = self-declared past handovers, treat as GIVEN.
UPDATE "card_handovers"
SET "status" = 'GIVEN',
    "given_at" = COALESCE("given_at", "timestamp")
WHERE "submitted_by" IS NULL;--> statement-breakpoint

UPDATE "card_handovers"
SET "submitted_by" = 'legacy-import'
WHERE "submitted_by" IS NULL;--> statement-breakpoint

ALTER TABLE "card_handovers" ALTER COLUMN "submitted_by" SET NOT NULL;--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "card_handovers_status_idx"
  ON "card_handovers" ("status");--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "card_handovers_submitted_by_idx"
  ON "card_handovers" ("submitted_by");
