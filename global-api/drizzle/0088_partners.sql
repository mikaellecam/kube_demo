-- Partenaires (modules/application/partners): the BDE's brand partnerships.
-- A BDE-managed category list (partner_categories) + the partners themselves +
-- a partner↔category join, mirroring the carte place-category shape exactly.
--
-- Offers live in a jsonb column on the partner rather than in a table of their
-- own: one to three per partner, only ever read through their parent, never
-- queried across partners. Same call as contact_entries.fields.
--
-- `cotisants_only` gates the promo CODE, never the partner: a non-cotisant still
-- sees the brand and the deal, which is the point of showing what a cotisation
-- buys. The blanking happens server-side in PartnersService.
--
-- Greenfield; no backfill. Seeds six starter categories and repoints the
-- existing "Mes avantages BDE" menu tile, which was the markdown stand-in this
-- module replaces.

-- ── partner_categories ──────────────────────────────────────
CREATE TABLE IF NOT EXISTS "partner_categories" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "deleted_at" timestamp with time zone,
  "name" text NOT NULL,
  "slug" text NOT NULL,
  "sort_order" integer DEFAULT 0 NOT NULL
);--> statement-breakpoint

-- Name frees up on archive; slug is the immutable mobile filter key, so it is
-- unique even across archived rows.
CREATE UNIQUE INDEX IF NOT EXISTS "partner_categories_name_uniq" ON "partner_categories" ("name") WHERE "deleted_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "partner_categories_slug_uniq" ON "partner_categories" ("slug");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "partner_categories_sort_idx" ON "partner_categories" ("sort_order");--> statement-breakpoint

-- ── partners ────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS "partners" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "deleted_at" timestamp with time zone,
  "name" text NOT NULL,
  "logo_url" text,
  "description" text DEFAULT '' NOT NULL,
  "website_url" text,
  "cotisants_only" boolean DEFAULT false NOT NULL,
  "offers" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "sort_order" integer DEFAULT 0 NOT NULL,
  "is_published" boolean DEFAULT true NOT NULL,
  "created_by" text
);--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "partners_list_idx" ON "partners" ("is_published", "deleted_at", "sort_order");--> statement-breakpoint
-- Active rows only, so archiving a partner frees its name for a re-signing.
CREATE UNIQUE INDEX IF NOT EXISTS "partners_name_uniq" ON "partners" ("name") WHERE "deleted_at" IS NULL;--> statement-breakpoint

-- ── partner_category_links (join) ───────────────────────────
CREATE TABLE IF NOT EXISTS "partner_category_links" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "deleted_at" timestamp with time zone,
  "partner_id" uuid NOT NULL REFERENCES "partners"("id") ON DELETE CASCADE,
  "category_id" uuid NOT NULL REFERENCES "partner_categories"("id") ON DELETE RESTRICT
);--> statement-breakpoint

-- Plain (non-partial) unique on purpose: the service soft-deletes a dropped link
-- and revives it with ON CONFLICT DO UPDATE, which needs the archived row to
-- still collide. Same as org_categories and place_category_links.
CREATE UNIQUE INDEX IF NOT EXISTS "partner_category_links_partner_category_uniq" ON "partner_category_links" ("partner_id", "category_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "partner_category_links_partner_idx" ON "partner_category_links" ("partner_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "partner_category_links_category_idx" ON "partner_category_links" ("category_id");--> statement-breakpoint

-- Seed the starter taxonomy (idempotent on slug). The pôle renames and extends
-- this from the dashboard; the slugs it ships with are permanent.
INSERT INTO "partner_categories" ("name", "slug", "sort_order") VALUES
  ('Restauration', 'restauration', 0),
  ('Vêtements', 'vetements', 1),
  ('Sport', 'sport', 2),
  ('Culture & Sorties', 'culture-sorties', 3),
  ('Beauté & Bien-être', 'beaute-bien-etre', 4),
  ('Voyage & Transport', 'voyage-transport', 5)
ON CONFLICT ("slug") DO NOTHING;--> statement-breakpoint

-- Repoint the menu tile that used to host partnerships as markdown cards. The
-- href guard keeps this idempotent AND non-destructive: if somebody has already
-- retargeted or relabelled the tile by hand, this leaves it alone.
UPDATE "app_menu_items"
SET "label" = 'Partenaires',
    "icon" = 'fa6:tags',
    "href" = '/(app)/(tabs)/menu/partenaires',
    "updated_at" = now()
WHERE "key" = 'avantages'
  AND "deleted_at" IS NULL
  AND "href" = '/(app)/(tabs)/menu/infos/avantages';
