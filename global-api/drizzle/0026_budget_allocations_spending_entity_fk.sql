-- Sprint 4 — budget_allocations links to spending_entities (not raw orgs) so
-- the mandate report compares actual vs. allocated on the same axis as the
-- Bilan. Backfill via ORG_LINE lookup, then drop organization_id.

ALTER TABLE "budget_allocations"
  ADD COLUMN IF NOT EXISTS "spending_entity_id" uuid
    REFERENCES "spending_entities"("id") ON DELETE SET NULL;--> statement-breakpoint

UPDATE "budget_allocations" ba
SET "spending_entity_id" = se."id"
FROM "spending_entities" se
WHERE se."parent_org_id" = ba."organization_id"
  AND se."kind" = 'ORG_LINE'
  AND se."deleted_at" IS NULL
  AND ba."organization_id" IS NOT NULL
  AND ba."spending_entity_id" IS NULL;--> statement-breakpoint

ALTER TABLE "budget_allocations" DROP COLUMN IF EXISTS "organization_id";--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "budget_allocations_mandate_idx"
  ON "budget_allocations" ("mandate_year");--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "budget_allocations_entity_idx"
  ON "budget_allocations" ("spending_entity_id");--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS "budget_allocations_entity_mandate_uniq"
  ON "budget_allocations" ("spending_entity_id", "mandate_year")
  WHERE "deleted_at" IS NULL AND "spending_entity_id" IS NOT NULL;
