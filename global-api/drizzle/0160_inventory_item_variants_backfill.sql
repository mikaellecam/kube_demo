-- GENERAL-185: every item, deleted ones included (their closed reservation lines
-- need a format too), gets one unlabelled format carrying its current quantity,
-- dated like the item so its history stays honest.
INSERT INTO "inventory_item_variants" ("item_id", "label", "quantity", "created_at", "updated_at")
SELECT "id", NULL, "quantity", "created_at", "updated_at" FROM "inventory_items";
--> statement-breakpoint
UPDATE "inventory_reservation_lines" l
SET "variant_id" = v."id"
FROM "inventory_item_variants" v
WHERE v."item_id" = l."item_id";
