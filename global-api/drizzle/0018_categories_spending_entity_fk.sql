-- Categories: organization_id → spending_entity_id.
--
-- V1 categories link to a spending entity rather than directly to an org.
-- Backfill maps the existing organization_id to the ORG_LINE spending entity
-- created in 0017 for that organization. Categories with NULL organization_id
-- stay NULL (BDE-global).

ALTER TABLE "categories"
  ADD COLUMN IF NOT EXISTS "spending_entity_id" uuid
    REFERENCES "spending_entities"("id") ON DELETE SET NULL;--> statement-breakpoint

UPDATE "categories" c
SET "spending_entity_id" = se."id"
FROM "spending_entities" se
WHERE se."parent_org_id" = c."organization_id"
  AND se."kind" = 'ORG_LINE'
  AND se."deleted_at" IS NULL
  AND c."organization_id" IS NOT NULL
  AND c."spending_entity_id" IS NULL;--> statement-breakpoint

ALTER TABLE "categories" DROP COLUMN IF EXISTS "organization_id";
