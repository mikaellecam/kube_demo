-- Member-card event scanner attendance (modules/events). One row per
-- (event, student) — the door scan is idempotent; a repeat scan hits the
-- partial-unique index and is reported as "already checked in" (anti-passback).
-- Greenfield table; no backfill. Hand-written (kept in sync with
-- event-check-in.schema.ts + meta/_journal.json entry idx 55).

CREATE TABLE IF NOT EXISTS "event_check_ins" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	"event_id" uuid NOT NULL,
	"student_id" uuid NOT NULL,
	"checked_in_by" text NOT NULL,
	"checked_in_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "event_check_ins" ADD CONSTRAINT "event_check_ins_event_id_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."events"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "event_check_ins" ADD CONSTRAINT "event_check_ins_student_id_students_id_fk" FOREIGN KEY ("student_id") REFERENCES "public"."students"("id") ON DELETE restrict ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "event_check_ins_event_student_uniq" ON "event_check_ins" USING btree ("event_id","student_id") WHERE "deleted_at" is null;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "event_check_ins_event_idx" ON "event_check_ins" USING btree ("event_id");
