-- The "Colocs" and "Menus du RU" tiles on the app's Menu screen.
--
-- Both screens shipped (GENERAL-140, the RU menu) without a tile, so outside a
-- global search "voir tout" a student could not reach them until someone added
-- the entry by hand in the dashboard. Inventaire got its tile from 0127 only
-- because its gate needs a fixed key; nothing seeded the screens that did not.
--
-- Safe on every installed build: both hrefs are in the app's APP_ROUTES. Each
-- tile is skipped if ANY row, live or deleted, already has its key or points at
-- its screen, so an entry made by hand is not duplicated and one deleted on
-- purpose does not come back. Appended after the existing Menu entries.
INSERT INTO "app_menu_items" ("screen", "key", "label", "icon", "variant", "href", "sort_order")
SELECT 'MENU', seed."key", seed."label", seed."icon", 'TILE', seed."href",
       COALESCE(
         (SELECT MAX("sort_order") FROM "app_menu_items" WHERE "screen" = 'MENU' AND "deleted_at" IS NULL),
         0
       ) + seed."rank"
FROM (VALUES
  ('colocs', 'Colocs', 'fa6:people-group', '/(app)/(tabs)/menu/colocs', 1),
  ('ru', 'Menus du RU', 'fa6:utensils', '/(app)/(tabs)/menu/ru', 2)
) AS seed("key", "label", "icon", "href", "rank")
WHERE NOT EXISTS (
  SELECT 1 FROM "app_menu_items" existing
  WHERE existing."key" = seed."key" OR existing."href" = seed."href"
);
