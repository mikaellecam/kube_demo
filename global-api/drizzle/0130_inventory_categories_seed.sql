-- Inventory categories become a managed list (inventory_categories, 0129)
-- instead of free text on each item.
--
-- 1. A starter list the BDE edits from the dashboard (Inventaire > Catégories).
-- 2. Every free-text category already typed on an item (staging testing since
--    0126) that the list does not cover, case-insensitively, becomes a category,
--    so nothing typed so far is lost.
-- 3. Items point at their category by name. The text column is dropped in 0131.
--
-- Idempotent: a name already present (live, any case) is never inserted twice.
INSERT INTO "inventory_categories" ("name")
SELECT v."name"
FROM (VALUES
  ('Alcools'),
  ('Softs'),
  ('Bar et vaisselle'),
  ('Épicerie'),
  ('Sono et lumière'),
  ('Décoration'),
  ('Déguisements'),
  ('Sport et jeux'),
  ('Entretien et hygiène'),
  ('Fournitures'),
  ('Sécurité'),
  ('Mobilier et extérieur')
) AS v("name")
WHERE NOT EXISTS (
  SELECT 1 FROM "inventory_categories" c
  WHERE lower(c."name") = lower(v."name") AND c."deleted_at" IS NULL
);
--> statement-breakpoint
INSERT INTO "inventory_categories" ("name")
SELECT DISTINCT ON (lower(btrim(i."category"))) btrim(i."category")
FROM "inventory_items" i
WHERE i."category" IS NOT NULL
  AND btrim(i."category") <> ''
  AND NOT EXISTS (
    SELECT 1 FROM "inventory_categories" c
    WHERE lower(c."name") = lower(btrim(i."category")) AND c."deleted_at" IS NULL
  )
ORDER BY lower(btrim(i."category")), i."created_at";
--> statement-breakpoint
UPDATE "inventory_items" i
SET "category_id" = c."id"
FROM "inventory_categories" c
WHERE i."category_id" IS NULL
  AND i."category" IS NOT NULL
  AND lower(c."name") = lower(btrim(i."category"))
  AND c."deleted_at" IS NULL;
