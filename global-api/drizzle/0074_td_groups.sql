-- TD groups (modules/td-groups) — TEMPORARY, for the rentrée.
--
-- The school splits the first-years into TD groups and tells nobody. The BDE
-- imports that list here; a QR code on a poster sends students to a public page
-- where they type their name and get their group back.
--
-- This whole migration is meant to be reversed once the event is over:
--   DROP TABLE "td_entries"; DROP TABLE "td_lists";
--   DELETE FROM "permission_grants" WHERE "module" = 'td-groups';
-- The `td-groups` grant needs no DDL — permission_grants.module is free text.
--
-- Greenfield; no backfill.

-- ── td_lists ────────────────────────────────────────────────
-- One row per import, carrying the switches for the public lookup: which list
-- is live, whether the lookup answers at all, and the token printed in the QR.
CREATE TABLE IF NOT EXISTS "td_lists" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "deleted_at" timestamp with time zone,
  "label" text NOT NULL,
  "source_filename" text,
  "is_active" boolean DEFAULT false NOT NULL,
  "lookup_enabled" boolean DEFAULT false NOT NULL,
  "lookup_token" text NOT NULL,
  "entry_count" integer DEFAULT 0 NOT NULL,
  "imported_by" text
);--> statement-breakpoint

DO $$ BEGIN
  ALTER TABLE "td_lists" ADD CONSTRAINT "td_lists_imported_by_user_id_fk"
    FOREIGN KEY ("imported_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint

-- Exactly one live list. Partial, so retired and soft-deleted imports are kept
-- for reference without fighting over the constraint.
CREATE UNIQUE INDEX IF NOT EXISTS "td_lists_one_active_uniq"
  ON "td_lists" ("is_active") WHERE "is_active" AND "deleted_at" IS NULL;--> statement-breakpoint

-- ── td_entries ──────────────────────────────────────────────
-- No deleted_at on purpose: these rows are bulk-inserted and hard-deleted.
-- Retiring a list is a flag on the parent; erasing one is DELETE, which is the
-- point for nominative data held for a week about people who never signed up.
CREATE TABLE IF NOT EXISTS "td_entries" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "list_id" uuid NOT NULL,
  "first_name" text NOT NULL,
  "last_name" text NOT NULL,
  "group_label" text NOT NULL,
  "normalized_first" text NOT NULL,
  "normalized_last" text NOT NULL,
  "raw" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "source_row" integer NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint

DO $$ BEGIN
  ALTER TABLE "td_entries" ADD CONSTRAINT "td_entries_list_id_td_lists_id_fk"
    FOREIGN KEY ("list_id") REFERENCES "public"."td_lists"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "td_entries_lookup_idx" ON "td_entries" ("list_id", "normalized_last");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "td_entries_group_idx" ON "td_entries" ("list_id", "group_label");
