-- Subscriptions (modules/subscriptions): a student's opt-in follows of A&C orgs
-- (org_subscriptions) + their global notification-category toggles
-- (notification_preferences). Greenfield; no backfill. Also adds the in-app
-- notification type fired to subscribers when a followed org's event is approved.

DO $$ BEGIN
  CREATE TYPE "public"."notification_category" AS ENUM ('BDE_ANNOUNCEMENTS', 'SHOTGUNS');
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint

-- ── org_subscriptions ───────────────────────────────────────
CREATE TABLE IF NOT EXISTS "org_subscriptions" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "deleted_at" timestamp with time zone,
  "student_id" uuid NOT NULL REFERENCES "students"("id") ON DELETE CASCADE,
  "org_id" uuid NOT NULL REFERENCES "organizations"("id") ON DELETE CASCADE
);--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS "org_subscriptions_student_org_uniq" ON "org_subscriptions" ("student_id", "org_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "org_subscriptions_org_idx" ON "org_subscriptions" ("org_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "org_subscriptions_student_idx" ON "org_subscriptions" ("student_id");--> statement-breakpoint

-- ── notification_preferences ────────────────────────────────
CREATE TABLE IF NOT EXISTS "notification_preferences" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "deleted_at" timestamp with time zone,
  "student_id" uuid NOT NULL REFERENCES "students"("id") ON DELETE CASCADE,
  "category" "public"."notification_category" NOT NULL,
  "enabled" boolean NOT NULL
);--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS "notification_preferences_student_category_uniq" ON "notification_preferences" ("student_id", "category");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "notification_preferences_student_idx" ON "notification_preferences" ("student_id");--> statement-breakpoint

-- A followed org's event went live → subscribers get this in their in-app feed.
ALTER TYPE "public"."notification_type" ADD VALUE IF NOT EXISTS 'EVENT_PUBLISHED';
