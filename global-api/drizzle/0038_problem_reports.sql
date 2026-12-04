-- Student problem reports (in-DB ticketing) — modules/support. Replaces emailing
-- the BDE; links to the submitter's student row so they can be contacted.
DO $$ BEGIN
  CREATE TYPE "public"."problem_report_category" AS ENUM ('BUG', 'QUESTION', 'AUTRE');
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint

DO $$ BEGIN
  CREATE TYPE "public"."problem_report_status" AS ENUM ('OPEN', 'IN_PROGRESS', 'RESOLVED');
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "problem_reports" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "deleted_at" timestamp with time zone,
  "student_id" uuid REFERENCES "students"("id") ON DELETE SET NULL,
  "reported_by" text,
  "category" "public"."problem_report_category" NOT NULL,
  "message" text NOT NULL,
  "status" "public"."problem_report_status" DEFAULT 'OPEN' NOT NULL,
  "handled_by" text,
  "handled_notes" text,
  "app_context" text
);--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "problem_reports_status_idx" ON "problem_reports" ("status");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "problem_reports_student_idx" ON "problem_reports" ("student_id");
