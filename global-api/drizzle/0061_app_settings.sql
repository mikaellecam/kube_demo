-- App-wide settings (modules/settings) — a singleton row holding the small bits
-- of global config the BDE edits without an app release. Today: the public BDE
-- website URL (opened from the mobile Paramètres screen). Seeds one row with the
-- URL that was previously hardcoded in the app, so behaviour is unchanged.

CREATE TABLE IF NOT EXISTS "app_settings" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "deleted_at" timestamp with time zone,
  "bde_website_url" text,
  "updated_by" text
);
--> statement-breakpoint
INSERT INTO "app_settings" ("bde_website_url")
SELECT 'https://bde.insahdf.fr'
WHERE NOT EXISTS (SELECT 1 FROM "app_settings");
