-- In-DB notification feed (modules/notifications). Each row targets either an
-- org recipient (an A&C account) or a group audience (the BDE app validators).
DO $$ BEGIN
  CREATE TYPE "public"."notification_type" AS ENUM ('AC_SUBMISSION_SUBMITTED', 'AC_SUBMISSION_APPROVED', 'AC_SUBMISSION_REJECTED');
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint

DO $$ BEGIN
  CREATE TYPE "public"."notification_audience" AS ENUM ('APP_VALIDATORS');
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "notifications" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "deleted_at" timestamp with time zone,
  "type" "public"."notification_type" NOT NULL,
  "recipient_org_id" uuid REFERENCES "organizations"("id") ON DELETE CASCADE,
  "audience" "public"."notification_audience",
  "title" text NOT NULL,
  "body" text NOT NULL,
  "data" jsonb,
  "read_at" timestamp with time zone
);--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "notifications_recipient_org_idx" ON "notifications" ("recipient_org_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "notifications_audience_idx" ON "notifications" ("audience");
