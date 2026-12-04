-- A&C categories/themes (modules/organizations): a BDI-managed reference list
-- (ac_categories) + an org↔category join (org_categories). These are the themes
-- the mobile "Assos & Clubs" directory filters by — replacing the old Club/Asso
-- filter. Each A&C sets its own (≤3) from its "Mon org" page; immediate, no
-- moderation. Greenfield; no backfill. Seeds the 10 master themes.

-- ── ac_categories ───────────────────────────────────────────
CREATE TABLE IF NOT EXISTS "ac_categories" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "deleted_at" timestamp with time zone,
  "name" text NOT NULL,
  "slug" text NOT NULL,
  "sort_order" integer DEFAULT 0 NOT NULL
);--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS "ac_categories_name_uniq" ON "ac_categories" ("name") WHERE "deleted_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "ac_categories_slug_uniq" ON "ac_categories" ("slug");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ac_categories_sort_idx" ON "ac_categories" ("sort_order");--> statement-breakpoint

-- ── org_categories (join) ───────────────────────────────────
CREATE TABLE IF NOT EXISTS "org_categories" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "deleted_at" timestamp with time zone,
  "org_id" uuid NOT NULL REFERENCES "organizations"("id") ON DELETE CASCADE,
  "category_id" uuid NOT NULL REFERENCES "ac_categories"("id") ON DELETE RESTRICT
);--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS "org_categories_org_category_uniq" ON "org_categories" ("org_id", "category_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "org_categories_org_idx" ON "org_categories" ("org_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "org_categories_category_idx" ON "org_categories" ("category_id");--> statement-breakpoint

-- Seed the 10 master themes (idempotent on slug).
INSERT INTO "ac_categories" ("name", "slug", "sort_order") VALUES
  ('Sport', 'sport', 0),
  ('Sciences & Technologie', 'sciences-technologie', 1),
  ('Arts & Culture', 'arts-culture', 2),
  ('Musique', 'musique', 3),
  ('Solidarité & Humanitaire', 'solidarite-humanitaire', 4),
  ('Entrepreneuriat', 'entrepreneuriat', 5),
  ('Médias & Communication', 'medias-communication', 6),
  ('International', 'international', 7),
  ('Jeux & E-sport', 'jeux-e-sport', 8),
  ('Gastronomie & Œnologie', 'gastronomie-oenologie', 9)
ON CONFLICT ("slug") DO NOTHING;
