-- Unified Student identity (foundation for V1+ A&C management and V2 scan).
-- Creates the `students` anchor table. Empty on create; subsequent migration
-- 0008 backfills it from `cotisants` and `org_members`.
--
-- The `userId` FK to `user(id)` is text (better-auth) and unique — one
-- Authentik user maps to at most one student. ON DELETE SET NULL keeps the
-- student row when an Authentik user is purged (rare, but possible).

DO $$ BEGIN
  CREATE TYPE "public"."student_created_via" AS ENUM(
    'AUTHENTIK_CLAIM', 'COTISATION', 'ROSTER', 'IMPORT', 'ADMIN'
  );
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "students" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "user_id" text REFERENCES "user"("id") ON DELETE SET NULL,
  "first_name" text NOT NULL,
  "last_name" text NOT NULL,
  "normalized_full_name" text NOT NULL,
  "school_email" text,
  "personal_email" text,
  "filiere_id" uuid REFERENCES "filieres"("id") ON DELETE SET NULL,
  "promotion" text,
  "matricule" text,
  "created_via" "public"."student_created_via" NOT NULL,
  "created_by" text REFERENCES "user"("id") ON DELETE SET NULL,
  "claimed_at" timestamp with time zone,
  "notes" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "archived_at" timestamp with time zone
);--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS "students_school_email_uniq"
  ON "students" ("school_email");--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS "students_user_id_uniq"
  ON "students" ("user_id");--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS "students_matricule_uniq"
  ON "students" ("matricule");--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "students_normalized_name_idx"
  ON "students" ("normalized_full_name");--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "students_filiere_idx"
  ON "students" ("filiere_id");
