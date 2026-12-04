-- Carte (modules/carte) — the campus map. A BDI-managed place-category taxonomy
-- (place_categories, the map filter chips), the markers themselves (places: BDI
-- standalone points + A&C locations, source enum), and a place↔category join
-- (place_category_links). A&C pins are immediate/unmoderated, one active per org.
-- Greenfield; no backfill. Seeds the initial place categories.

-- ── Enums ───────────────────────────────────────────────────
DO $$ BEGIN
  CREATE TYPE "public"."place_source" AS ENUM ('BDI', 'AC');
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint

-- ── place_categories ────────────────────────────────────────
CREATE TABLE IF NOT EXISTS "place_categories" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "deleted_at" timestamp with time zone,
  "name" text NOT NULL,
  "slug" text NOT NULL,
  "sort_order" integer DEFAULT 0 NOT NULL
);--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS "place_categories_name_uniq" ON "place_categories" ("name") WHERE "deleted_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "place_categories_slug_uniq" ON "place_categories" ("slug");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "place_categories_sort_idx" ON "place_categories" ("sort_order");--> statement-breakpoint

-- ── places ──────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS "places" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "deleted_at" timestamp with time zone,
  "source" "place_source" DEFAULT 'BDI' NOT NULL,
  "org_id" uuid REFERENCES "organizations"("id") ON DELETE CASCADE,
  "name" text,
  "slug" text,
  "description" text,
  "image_url" text,
  "building_code" text,
  "lat" double precision NOT NULL,
  "lng" double precision NOT NULL,
  "is_hidden" boolean DEFAULT false NOT NULL,
  "created_by" text
);--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "places_org_idx" ON "places" ("org_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "places_visible_idx" ON "places" ("is_hidden", "deleted_at");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "places_slug_uniq" ON "places" ("slug") WHERE "slug" IS NOT NULL AND "deleted_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "places_one_ac_per_org_uniq" ON "places" ("org_id") WHERE "source" = 'AC' AND "deleted_at" IS NULL;--> statement-breakpoint

-- ── place_category_links (join) ─────────────────────────────
CREATE TABLE IF NOT EXISTS "place_category_links" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "deleted_at" timestamp with time zone,
  "place_id" uuid NOT NULL REFERENCES "places"("id") ON DELETE CASCADE,
  "category_id" uuid NOT NULL REFERENCES "place_categories"("id") ON DELETE RESTRICT
);--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS "place_category_links_place_category_uniq" ON "place_category_links" ("place_id", "category_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "place_category_links_place_idx" ON "place_category_links" ("place_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "place_category_links_category_idx" ON "place_category_links" ("category_id");--> statement-breakpoint

-- Seed the initial place categories (idempotent on slug). The BDI can grow this.
INSERT INTO "place_categories" ("name", "slug", "sort_order") VALUES
  ('Lieux cultes de l''INSA', 'lieux-cultes', 0),
  ('Sports', 'sports', 1),
  ('Bars', 'bars', 2),
  ('Loisirs', 'loisirs', 3),
  ('Culture', 'culture', 4),
  ('Restauration', 'restauration', 5),
  ('Services', 'services', 6),
  ('Partenaires BDE', 'partenaires-bde', 7)
ON CONFLICT ("slug") DO NOTHING;
