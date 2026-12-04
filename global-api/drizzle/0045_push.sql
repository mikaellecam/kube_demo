-- Push notifications (modules/push): Expo push device tokens + a campaign record
-- for manual broadcasts (history/audit + the future per-user preferences seam via
-- `category`). Greenfield; no backfill.

DO $$ BEGIN
  CREATE TYPE "public"."push_platform" AS ENUM ('IOS', 'ANDROID');
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint

DO $$ BEGIN
  CREATE TYPE "public"."notification_campaign_status" AS ENUM ('PENDING', 'SENT', 'PARTIAL', 'FAILED');
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint

-- ── push_device_tokens ──────────────────────────────────────
CREATE TABLE IF NOT EXISTS "push_device_tokens" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "deleted_at" timestamp with time zone,
  "user_id" text NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  "student_id" uuid REFERENCES "students"("id") ON DELETE CASCADE,
  "token" text NOT NULL,
  "platform" "public"."push_platform" NOT NULL,
  "last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
  "disabled_at" timestamp with time zone
);--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS "push_device_tokens_token_uniq" ON "push_device_tokens" ("token");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "push_device_tokens_user_idx" ON "push_device_tokens" ("user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "push_device_tokens_student_idx" ON "push_device_tokens" ("student_id");--> statement-breakpoint

-- ── notification_campaigns ──────────────────────────────────
CREATE TABLE IF NOT EXISTS "notification_campaigns" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "deleted_at" timestamp with time zone,
  "created_by_user_id" text NOT NULL,
  "effective_org_id" text,
  "category" text DEFAULT 'announcement' NOT NULL,
  "title" text NOT NULL,
  "body" text NOT NULL,
  "audience_spec" jsonb NOT NULL,
  "data" jsonb,
  "recipient_count" integer DEFAULT 0 NOT NULL,
  "push_sent_count" integer DEFAULT 0 NOT NULL,
  "push_failed_count" integer DEFAULT 0 NOT NULL,
  "status" "public"."notification_campaign_status" DEFAULT 'PENDING' NOT NULL
);--> statement-breakpoint

-- Manual broadcasts land in the in-DB feed as a generic ANNOUNCEMENT type.
ALTER TYPE "public"."notification_type" ADD VALUE IF NOT EXISTS 'ANNOUNCEMENT';
