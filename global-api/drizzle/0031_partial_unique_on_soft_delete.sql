-- Make name/slug uniqueness ignore soft-deleted rows.
--
-- Until now, `organizations.name`, `organizations.slug`, and `bde_poles.slug`
-- carried a strict UNIQUE constraint. That meant a soft-deleted row kept the
-- name/slug "reserved" — archiving "BDA" then trying to create a new "BDA"
-- (or even a typo-fix rename) failed at the DB level with a confusing
-- `*_unique` constraint error.
--
-- This migration swaps the constraints for partial unique indexes filtered to
-- `deleted_at IS NULL`, matching the pattern already used by
-- `spending_entities` and `categories`. Active rows still can't collide;
-- archived rows no longer block reuse.

-- ── organizations ──────────────────────────────────────────────
ALTER TABLE "organizations"
  DROP CONSTRAINT IF EXISTS "organizations_name_unique";
--> statement-breakpoint

ALTER TABLE "organizations"
  DROP CONSTRAINT IF EXISTS "organizations_slug_unique";
--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS "organizations_name_active_uniq"
  ON "organizations" ("name")
  WHERE "deleted_at" IS NULL;
--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS "organizations_slug_active_uniq"
  ON "organizations" ("slug")
  WHERE "deleted_at" IS NULL;
--> statement-breakpoint

-- ── bde_poles ──────────────────────────────────────────────────
ALTER TABLE "bde_poles"
  DROP CONSTRAINT IF EXISTS "bde_poles_slug_unique";
--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS "bde_poles_slug_active_uniq"
  ON "bde_poles" ("slug")
  WHERE "deleted_at" IS NULL;
