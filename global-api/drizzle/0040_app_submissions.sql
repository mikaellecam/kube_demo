-- Generic app-content moderation pipeline (modules/application/content). An
-- author (an A&C) writes a payload, submits it, and the BDE validates before it
-- goes live; the latest APPROVED row per (kind, org) is the live content the
-- mobile directory serves.
DO $$ BEGIN
  CREATE TYPE "public"."app_submission_kind" AS ENUM ('AC_PROFILE');
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint

DO $$ BEGIN
  CREATE TYPE "public"."app_submission_status" AS ENUM ('DRAFT', 'PENDING', 'APPROVED', 'REJECTED');
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "app_submissions" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "deleted_at" timestamp with time zone,
  "kind" "public"."app_submission_kind" NOT NULL,
  "org_id" uuid REFERENCES "organizations"("id") ON DELETE CASCADE,
  "status" "public"."app_submission_status" DEFAULT 'DRAFT' NOT NULL,
  "payload" jsonb NOT NULL,
  "submitted_by" text,
  "submitted_at" timestamp with time zone,
  "reviewed_by" text,
  "reviewed_at" timestamp with time zone,
  "rejection_reason" text,
  "published_at" timestamp with time zone
);--> statement-breakpoint

-- One open (DRAFT|PENDING) submission per (kind, org): a single working copy.
CREATE UNIQUE INDEX IF NOT EXISTS "app_submissions_one_open_uniq" ON "app_submissions" ("kind","org_id") WHERE "status" in ('DRAFT', 'PENDING') and "deleted_at" is null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "app_submissions_live_idx" ON "app_submissions" ("kind","org_id","status");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "app_submissions_status_idx" ON "app_submissions" ("status");
