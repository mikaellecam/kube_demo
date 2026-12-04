-- app_menu_items — the mobile app's entry points, editable without an app release.
--
-- The services hub (the `menu` tab) and the Profil page currently build their
-- tiles and rows from arrays hardcoded inside the screen components. Changing
-- one means an OTA update, which reaches 500 students at their own pace and
-- never reaches a `development` build at all, or a store release. That is far
-- too heavy for what is a day-to-day editorial call: a page whose UI is not
-- presentable yet has to come off the menu today and go back on in a few weeks,
-- with no bundle in between.
--
-- This table holds those entrances. NOT the rooms: every screen still ships in
-- the mobile bundle, and every file under the app's `src/app/` tree stays a live
-- deep link, so hiding a row hides the entrance and nothing else. It is not a
-- security boundary. When the content itself must go, info_content_items
-- .is_published already does that.
--
-- Two things the columns encode that are easy to miss:
--   * `icon` NULL is meaningful on the MENU screen. An icon makes the entry an
--     84px picture tile, no icon makes it a 60px text tile. That is why there is
--     no FEATURED/LINK variant: it would allow "featured tile with no icon".
--   * the unique index on `key` is PARTIAL. A plain one plus soft deletion is
--     the bug that locked returning students out in 0054, where the key of a
--     deleted row stays burned forever.
--
-- Seeded below with exactly what the two screens render today, so the app looks
-- identical the moment this lands. One deliberate copy merge: the "avantages
-- carte" row had two wordings, one for cotisants and one for the others; a
-- single row carries a single label now, and the BDE can rename it.
CREATE TABLE IF NOT EXISTS "app_menu_items" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "deleted_at" timestamp with time zone,
  "screen" text NOT NULL,
  "key" text NOT NULL,
  "label" text NOT NULL,
  "icon" text,
  "variant" text NOT NULL,
  "href" text,
  "is_visible" boolean DEFAULT true NOT NULL,
  "sort_order" integer DEFAULT 0 NOT NULL,
  "created_by" text,
  "updated_by" text
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "app_menu_items_screen_idx"
  ON "app_menu_items" ("screen", "is_visible", "deleted_at", "sort_order");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "app_menu_items_key_uniq"
  ON "app_menu_items" ("key") WHERE "deleted_at" IS NULL;
--> statement-breakpoint
INSERT INTO "app_menu_items" ("screen", "key", "label", "icon", "variant", "href", "sort_order")
SELECT * FROM (VALUES
  ('MENU', 'search', 'Rechercher', NULL::text, 'SEARCH', NULL::text, 0),
  ('MENU', 'carte', 'La carte de l''INSA', NULL, 'BANNER', '/(app)/(tabs)/menu/carte', 1),
  ('MENU', 'scanner', 'Scanner une carte', 'fa6:qrcode', 'TILE', '/(app)/scanner', 2),
  ('MENU', 'annuaire', 'À qui m''adresser ?', 'fa6:address-book', 'TILE', '/(app)/(tabs)/menu/adresser', 3),
  ('MENU', 'avantages', 'Mes avantages BDE', 'fa6:tags', 'TILE', '/(app)/(tabs)/menu/infos/avantages', 4),
  ('MENU', 'assos', 'Assos & Clubs', 'fa6:face-grin-hearts', 'TILE', '/(app)/(tabs)/menu/associations', 5),
  ('MENU', 'guides', 'Guides de démarrage', NULL, 'TILE', '/(app)/(tabs)/menu/infos/guides', 6),
  ('MENU', 'ent', 'ENT', NULL, 'TILE', 'https://ent.uphf.fr/', 7),
  ('MENU', 'international', 'Étudiants internationaux', NULL, 'TILE', '/(app)/(tabs)/menu/infos/international', 8),
  ('MENU', 'chants', 'Les chants de l''INSA HdF', NULL, 'TILE', '/(app)/(tabs)/menu/infos/chants', 9),
  ('MENU', 'equipe', 'Découvre l''équipe BDE', NULL, 'TILE', '/(app)/(tabs)/menu/equipe', 10),
  ('PROFIL', 'profil-cotisation', 'Renouvelle ta cotisation', 'ion:refresh', 'DANGER', '/(app)/(tabs)/profil/cotisation', 0),
  ('PROFIL', 'profil-pourquoi-cotiser', 'Pourquoi cotiser ?', 'fa6:crown', 'PLAIN', '/(app)/(tabs)/profil/infos/pourquoi-cotiser', 1),
  ('PROFIL', 'profil-avantages-carte', 'Les avantages liés à ta carte BDE', 'ion:card', 'GOLD', '/(app)/(tabs)/profil/infos/avantages-carte', 2),
  ('PROFIL', 'profil-configuration', 'Terminer la configuration de l''appli BDE', 'ion:flag', 'PLAIN', '/(app)/(tabs)/profil/configuration', 3)
) AS seed("screen", "key", "label", "icon", "variant", "href", "sort_order")
WHERE NOT EXISTS (SELECT 1 FROM "app_menu_items");
