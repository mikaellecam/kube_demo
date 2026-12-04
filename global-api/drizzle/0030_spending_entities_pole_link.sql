-- Spending entities — explicit link to a BDE pôle.
--
-- Until now, the only way an entity could express "belongs to a specific
-- BDE pôle" was the naming convention 'Pôle X' produced by the migration
-- 0017 backfill. That's opaque to SQL joins and makes the upcoming UI
-- (create/edit entities tied to a pôle, e.g. "Concerts" under BDA) clumsy
-- to model. This adds a real nullable FK `bde_pole_id` so:
--
--   - bde_pole_id IS NOT NULL → activity tied to a specific BDE pôle
--                                 (parent_org_id remains UMBRELLA)
--   - bde_pole_id IS NULL     → BDE-global activity (e.g. "WEI") or
--                                 entity tied to an A&C club's own org row
--
-- Backfill: the auto-created pôle ORG_LINE entries ('Pôle X' under UMBRELLA)
-- get their FK set by name match. Names are preserved to avoid breaking
-- transactions and budgets that already FK to these rows by id.

ALTER TABLE "spending_entities"
  ADD COLUMN IF NOT EXISTS "bde_pole_id" uuid REFERENCES "bde_poles"("id") ON DELETE RESTRICT;
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "spending_entities_pole_idx"
  ON "spending_entities" ("bde_pole_id");
--> statement-breakpoint

UPDATE "spending_entities" se
SET "bde_pole_id" = p."id"
FROM "bde_poles" p
WHERE se."deleted_at" IS NULL
  AND se."bde_pole_id" IS NULL
  AND se."kind" = 'ORG_LINE'
  AND se."name" = ('Pôle ' || p."name")
  AND p."deleted_at" IS NULL;
