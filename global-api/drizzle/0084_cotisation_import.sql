-- Cotisation import (modules/cotisants) — the rentrée paper sheet.
--
-- Authentik, the servers and the network failed together at the rentrée, so
-- roughly 300 cotisations were collected on paper and exist only in a
-- spreadsheet. These tables are the staging area between that file and
-- `cotisants`.
--
-- Staging rather than a one-shot upload because the REVIEW is the expensive
-- part. School email addresses no longer work, so students enrol with personal
-- ones, there is no derivable address to match on, and name + promotion is the
-- only real key left. Most rows therefore need a human decision, and persisting
-- those decisions is what makes the review resumable, the commit re-runnable for
-- only the rows that failed, and the whole thing auditable.
--
-- Greenfield; no backfill.

DO $$ BEGIN
  CREATE TYPE "public"."cotisation_import_status" AS ENUM ('REVIEWING', 'COMMITTING', 'DONE');
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint

DO $$ BEGIN
  CREATE TYPE "public"."cotisation_import_decision" AS ENUM ('PENDING', 'ATTACH', 'CREATE', 'SKIP');
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint

DO $$ BEGIN
  CREATE TYPE "public"."cotisation_import_outcome" AS ENUM ('PENDING', 'IMPORTED', 'DUPLICATE', 'SKIPPED', 'FAILED');
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint

-- ── cotisation_imports ──────────────────────────────────────
-- One uploaded sheet. `self_claim_enabled` is the kill switch on the mobile
-- "réclamer ma cotisation" path, off by default and modelled on
-- td_lists.lookup_enabled: a student-facing surface needs a switch that closes
-- it after the rentrée without a deploy.
CREATE TABLE IF NOT EXISTS "cotisation_imports" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "deleted_at" timestamp with time zone,
  "label" text NOT NULL,
  "source_filename" text,
  "mandate_year" text NOT NULL,
  "mapping" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "status" "public"."cotisation_import_status" DEFAULT 'REVIEWING' NOT NULL,
  "row_count" integer DEFAULT 0 NOT NULL,
  "self_claim_enabled" boolean DEFAULT false NOT NULL,
  "imported_by" text
);--> statement-breakpoint

DO $$ BEGIN
  ALTER TABLE "cotisation_imports" ADD CONSTRAINT "cotisation_imports_imported_by_user_id_fk"
    FOREIGN KEY ("imported_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint

-- ── cotisation_import_rows ──────────────────────────────────
-- No deleted_at on purpose, same reasoning as td_entries: nominative data about
-- people who never signed up for anything, held only while the import is being
-- worked through. Erasing it is a hard DELETE via the purge route.
--
-- `paid_on` is nullable but load-bearing: it comes from the file's date sections
-- (a date appears once in column A and every row beneath it inherits it), and it
-- picks the treasury batch and the dated ledger line. A row without one blocks
-- the commit rather than defaulting to today.
--
-- `school_email` is only ever set by a human who knows the address. A DERIVED
-- one must never land here: students.school_email is the resolver's matching
-- key, and an unproven value lets the real owner fuse onto this record later.
CREATE TABLE IF NOT EXISTS "cotisation_import_rows" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "import_id" uuid NOT NULL,
  "sheet_name" text NOT NULL,
  "source_row" integer NOT NULL,
  "raw" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "first_name" text NOT NULL,
  "last_name" text NOT NULL,
  "promotion" text,
  "phone" text,
  "payment_method" "public"."cotisant_payment_method",
  "cotisation_type" "public"."cotisation_type",
  "paid_on" date,
  "school_email" text,
  "candidates" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "warnings" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "decision" "public"."cotisation_import_decision" DEFAULT 'PENDING' NOT NULL,
  "decided_student_id" uuid,
  "decided_by" text,
  "decided_at" timestamp with time zone,
  "outcome" "public"."cotisation_import_outcome" DEFAULT 'PENDING' NOT NULL,
  "cotisant_id" uuid,
  "error" text,
  "claim_attempts" integer DEFAULT 0 NOT NULL,
  "claimed_by_user_id" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint

DO $$ BEGIN
  ALTER TABLE "cotisation_import_rows" ADD CONSTRAINT "cotisation_import_rows_import_id_fk"
    FOREIGN KEY ("import_id") REFERENCES "public"."cotisation_imports"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint

DO $$ BEGIN
  ALTER TABLE "cotisation_import_rows" ADD CONSTRAINT "cotisation_import_rows_decided_student_id_fk"
    FOREIGN KEY ("decided_student_id") REFERENCES "public"."students"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint

DO $$ BEGIN
  ALTER TABLE "cotisation_import_rows" ADD CONSTRAINT "cotisation_import_rows_decided_by_user_id_fk"
    FOREIGN KEY ("decided_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint

DO $$ BEGIN
  ALTER TABLE "cotisation_import_rows" ADD CONSTRAINT "cotisation_import_rows_cotisant_id_fk"
    FOREIGN KEY ("cotisant_id") REFERENCES "public"."cotisants"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint

DO $$ BEGIN
  ALTER TABLE "cotisation_import_rows" ADD CONSTRAINT "cotisation_import_rows_claimed_by_user_id_fk"
    FOREIGN KEY ("claimed_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint

-- One row per line of the source file, so a re-import of the same sheet cannot
-- silently double every payment in it.
CREATE UNIQUE INDEX IF NOT EXISTS "cotisation_import_rows_source_uniq"
  ON "cotisation_import_rows" ("import_id", "sheet_name", "source_row");--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "cotisation_import_rows_decision_idx"
  ON "cotisation_import_rows" ("import_id", "decision");--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "cotisation_import_rows_outcome_idx"
  ON "cotisation_import_rows" ("import_id", "outcome");--> statement-breakpoint

-- ── student_duplicate_dismissals ────────────────────────────
-- "These two are not the same person."
--
-- The duplicates queue recomputes its suggestions on every read, so that a
-- student who signs up today shows against their ghost today. Without a record
-- of what has been rejected, the same non-pair resurfaces on every read forever
-- and the queue never reaches zero.
CREATE TABLE IF NOT EXISTS "student_duplicate_dismissals" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "kept_student_id" uuid NOT NULL,
  "ghost_student_id" uuid NOT NULL,
  "dismissed_by" text,
  "dismissed_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint

DO $$ BEGIN
  ALTER TABLE "student_duplicate_dismissals" ADD CONSTRAINT "student_duplicate_dismissals_kept_fk"
    FOREIGN KEY ("kept_student_id") REFERENCES "public"."students"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint

DO $$ BEGIN
  ALTER TABLE "student_duplicate_dismissals" ADD CONSTRAINT "student_duplicate_dismissals_ghost_fk"
    FOREIGN KEY ("ghost_student_id") REFERENCES "public"."students"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint

DO $$ BEGIN
  ALTER TABLE "student_duplicate_dismissals" ADD CONSTRAINT "student_duplicate_dismissals_by_fk"
    FOREIGN KEY ("dismissed_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS "student_duplicate_dismissals_pair_uniq"
  ON "student_duplicate_dismissals" ("kept_student_id", "ghost_student_id");
