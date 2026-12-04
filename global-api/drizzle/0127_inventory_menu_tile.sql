-- The "Inventaire" tile on the app's Menu screen (GENERAL-146).
--
-- Safe on every installed build. An older build drops any href missing from its
-- APP_ROUTES, so it never shows the tile. A newer build shows it only to BDE
-- members, through the `inventaire` LOCAL_GATES entry in
-- mobile/src/features/menu/menu-items.ts. That gate matches on the key, which is
-- why the row is seeded here with a fixed key instead of being left to the menu
-- editor: an editor-made row would get another key and show to every student.
--
-- Appended after the existing Menu entries; idempotent if the key already exists.
INSERT INTO "app_menu_items" ("screen", "key", "label", "icon", "variant", "href", "sort_order")
SELECT 'MENU', 'inventaire', 'Inventaire', 'fa6:boxes-stacked', 'TILE', '/(app)/(tabs)/menu/inventaire',
       COALESCE(
         (SELECT MAX("sort_order") FROM "app_menu_items" WHERE "screen" = 'MENU' AND "deleted_at" IS NULL),
         0
       ) + 1
WHERE NOT EXISTS (
  SELECT 1 FROM "app_menu_items" WHERE "key" = 'inventaire' AND "deleted_at" IS NULL
);
