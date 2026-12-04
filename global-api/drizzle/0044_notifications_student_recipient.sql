-- Per-student notification recipient + events-lifecycle notification types.
-- Additive only; no backfill. PG 16 allows ADD VALUE inside a transaction; the
-- new values just aren't usable until the migration commits (we don't use them
-- here).
ALTER TYPE "public"."notification_type" ADD VALUE IF NOT EXISTS 'EVENT_SUBMITTED';--> statement-breakpoint
ALTER TYPE "public"."notification_type" ADD VALUE IF NOT EXISTS 'EVENT_APPROVED';--> statement-breakpoint
ALTER TYPE "public"."notification_type" ADD VALUE IF NOT EXISTS 'EVENT_REJECTED';--> statement-breakpoint
ALTER TYPE "public"."notification_type" ADD VALUE IF NOT EXISTS 'EVENT_RESULT_CONFIRMED';--> statement-breakpoint
ALTER TYPE "public"."notification_type" ADD VALUE IF NOT EXISTS 'EVENT_RESULT_WAITLISTED';--> statement-breakpoint
ALTER TYPE "public"."notification_type" ADD VALUE IF NOT EXISTS 'EVENT_RESULT_REJECTED';--> statement-breakpoint
ALTER TYPE "public"."notification_audience" ADD VALUE IF NOT EXISTS 'EVENT_VALIDATORS';--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN IF NOT EXISTS "recipient_student_id" uuid REFERENCES "students"("id") ON DELETE CASCADE;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "notifications_recipient_student_idx" ON "notifications" ("recipient_student_id");
