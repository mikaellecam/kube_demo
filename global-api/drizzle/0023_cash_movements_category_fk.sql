-- Sprint 3 — cash movements get a categoryId FK (same `categories` table as
-- transactions) so Caisse spending shows up in the Bilan via category →
-- spending_entity. The legacy free-text `category` column is kept for one
-- release window; drop in Sprint 7 after all rows are migrated.

ALTER TABLE "cash_movements"
  ADD COLUMN IF NOT EXISTS "category_id" uuid
    REFERENCES "categories"("id") ON DELETE SET NULL;--> statement-breakpoint

ALTER TABLE "cash_movements"
  ADD COLUMN IF NOT EXISTS "created_by" text;--> statement-breakpoint

-- Backfill: match the free-text `category` to a categories.name (case
-- insensitive). Unmatched rows stay NULL (treasurer can re-categorize them
-- from the UI once cash registers ship).
UPDATE "cash_movements" cm
SET "category_id" = c."id"
FROM "categories" c
WHERE cm."category_id" IS NULL
  AND cm."category" IS NOT NULL
  AND lower(cm."category") = lower(c."name")
  AND c."deleted_at" IS NULL;--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "cash_movements_register_date_idx"
  ON "cash_movements" ("cash_register_id", "date");--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "cash_movements_category_idx"
  ON "cash_movements" ("category_id");
