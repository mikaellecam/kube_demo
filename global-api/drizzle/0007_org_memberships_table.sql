-- Unified `org_memberships` table — replaces `org_members` after backfill.
-- Many-to-many between `students` and `organizations`, scoped per mandate
-- year. Used for A&C rosters (and named BDE officer roles if you want them).
-- The yearly BDE cotisation does NOT live here — see `cotisants`.

CREATE TABLE IF NOT EXISTS "org_memberships" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "student_id" uuid NOT NULL REFERENCES "students"("id") ON DELETE CASCADE,
  "org_id" uuid NOT NULL REFERENCES "organizations"("id") ON DELETE CASCADE,
  "mandate_year" text NOT NULL,
  "role_in_org" text,
  "created_by" text REFERENCES "user"("id") ON DELETE SET NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "archived_at" timestamp with time zone
);--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS "org_memberships_student_org_mandate_uniq"
  ON "org_memberships" ("student_id", "org_id", "mandate_year");--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "org_memberships_org_mandate_idx"
  ON "org_memberships" ("org_id", "mandate_year");--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "org_memberships_student_idx"
  ON "org_memberships" ("student_id");
