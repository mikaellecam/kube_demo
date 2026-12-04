-- Contacts (modules/application/contacts) — the "À qui m'adresser ?" help
-- directory: BDE-authored categories → question entries, each carrying a dynamic
-- jsonb list of typed contact fields (phone/email/website/location/hours/text).
-- Immediate / unmoderated (the `application` grant); only published rows reach
-- students. Greenfield; no backfill.

-- ── Enums ───────────────────────────────────────────────────
DO $$ BEGIN
  CREATE TYPE "public"."contact_category_kind" AS ENUM ('EMERGENCY', 'STANDARD');
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint

-- ── contact_categories ──────────────────────────────────────
CREATE TABLE IF NOT EXISTS "contact_categories" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "deleted_at" timestamp with time zone,
  "label" text NOT NULL,
  "kind" "contact_category_kind" DEFAULT 'STANDARD' NOT NULL,
  "sort_order" integer DEFAULT 0 NOT NULL,
  "is_published" boolean DEFAULT true NOT NULL,
  "created_by" text
);--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "contact_categories_order_idx" ON "contact_categories" ("is_published", "deleted_at", "sort_order");--> statement-breakpoint

-- ── contact_entries ─────────────────────────────────────────
CREATE TABLE IF NOT EXISTS "contact_entries" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "deleted_at" timestamp with time zone,
  "category_id" uuid NOT NULL,
  "question" text NOT NULL,
  "fields" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "sort_order" integer DEFAULT 0 NOT NULL,
  "is_published" boolean DEFAULT true NOT NULL,
  "created_by" text
);--> statement-breakpoint

DO $$ BEGIN
  ALTER TABLE "contact_entries" ADD CONSTRAINT "contact_entries_category_id_contact_categories_id_fk"
    FOREIGN KEY ("category_id") REFERENCES "public"."contact_categories"("id") ON DELETE restrict ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "contact_entries_category_idx" ON "contact_entries" ("category_id", "is_published", "deleted_at", "sort_order");
