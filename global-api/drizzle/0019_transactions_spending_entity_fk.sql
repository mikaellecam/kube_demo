-- Add spending_entity_id to transactions, denormalized from category.
-- Plus the indexes the V1 list-by-filter and Bilan aggregations need.

ALTER TABLE "transactions"
  ADD COLUMN IF NOT EXISTS "spending_entity_id" uuid
    REFERENCES "spending_entities"("id") ON DELETE SET NULL;--> statement-breakpoint

-- Backfill: copy the category's spending_entity_id onto each transaction.
UPDATE "transactions" t
SET "spending_entity_id" = c."spending_entity_id"
FROM "categories" c
WHERE c."id" = t."category_id"
  AND t."spending_entity_id" IS NULL
  AND c."spending_entity_id" IS NOT NULL;--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "transactions_date_idx"
  ON "transactions" ("date");--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "transactions_spending_entity_date_idx"
  ON "transactions" ("spending_entity_id", "date");--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "transactions_category_idx"
  ON "transactions" ("category_id");
