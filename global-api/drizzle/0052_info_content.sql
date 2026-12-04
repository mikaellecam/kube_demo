-- Info content (modules/application/info-content) — BDE-authored cards behind the
-- mobile menu sections (Mes avantages BDE, Guides de démarrage, Étudiants
-- internationaux, Les chants de l'INSA HdF). Immediate / unmoderated: BDE staff
-- with the `application` grant author directly; only published rows reach
-- students. Greenfield; no backfill.

-- ── Enums ───────────────────────────────────────────────────
DO $$ BEGIN
  CREATE TYPE "public"."info_content_collection" AS ENUM ('avantages', 'guides', 'international', 'chants');
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint

-- ── info_content_items ──────────────────────────────────────
CREATE TABLE IF NOT EXISTS "info_content_items" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "deleted_at" timestamp with time zone,
  "collection" "info_content_collection" NOT NULL,
  "title" text NOT NULL,
  "subtitle" text,
  "emoji" text,
  "image_url" text,
  "body" text DEFAULT '' NOT NULL,
  "sort_order" integer DEFAULT 0 NOT NULL,
  "is_published" boolean DEFAULT true NOT NULL,
  "created_by" text
);--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "info_content_collection_idx" ON "info_content_items" ("collection", "is_published", "deleted_at", "sort_order");
