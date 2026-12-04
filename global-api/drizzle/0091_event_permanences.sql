-- Permanences (modules/permanences): encaissements at an event permanence, the
-- table a BDE crew sits at after a shotgun where the winners come and pay.
--
-- Four tables. Three are the facts the stand produces (who may pay, when the
-- table was staffed, who paid) and live in the permanences module. The fourth,
-- permanence_batches, is a ledger grouping owned by the transactions module.
--
-- Why permanence_batches exists at all: a session's takings mix cash with Lydia
-- and SumUp, and transactions.payment_method is a single NOT NULL enum, so one
-- session yields one ledger line per method. Each needs its own source_id.
-- transactions_source_uniq (migration 0028) is UNIQUE (source_type, source_id)
-- with NO deleted_at clause, so keying those lines on the session id with a
-- method-suffixed source_type would burn the key permanently the first time a
-- treasurer archives one: re-import would raise 23505 forever. A batch row mints
-- a fresh key instead, which is the same escape hatch cotisation_batches gets
-- from locking, and it is what lets an unwound import be a soft delete.
--
-- Greenfield; no backfill. Creates no enum it does not own: payment_method
-- exists since 0001 and cash_movement_type already carries PERMANENCE.

DO $$ BEGIN
  CREATE TYPE "public"."permanence_participant_status" AS ENUM ('ACCEPTED', 'WAITLIST');
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint

-- ── permanence_participants ─────────────────────────────────
-- student_id is NULLABLE on purpose: the import matches nobody and creates
-- nobody, so an imported row is a name, a surname and a promo. Bulk student
-- creation is what makes the cotisation import BDI-only, and this surface has to
-- stay open to whichever BDE staffer is holding the stand.
CREATE TABLE IF NOT EXISTS "permanence_participants" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "deleted_at" timestamp with time zone,
  "event_id" uuid NOT NULL REFERENCES "events"("id") ON DELETE cascade,
  "student_id" uuid REFERENCES "students"("id") ON DELETE restrict,
  "first_name" text NOT NULL,
  "last_name" text NOT NULL,
  "promotion" text,
  "status" "permanence_participant_status" DEFAULT 'ACCEPTED' NOT NULL,
  "expected_amount" numeric(10,2),
  "notes" text,
  "created_by" text NOT NULL
);--> statement-breakpoint

-- Covers only rows already attached to a student. Name-only rows dedupe on
-- nothing here, so PermanencesService.commitImport compares normalized names
-- itself; without that a re-run of the same sheet doubles the list.
CREATE UNIQUE INDEX IF NOT EXISTS "permanence_participants_event_student_uniq"
  ON "permanence_participants" ("event_id", "student_id")
  WHERE "student_id" IS NOT NULL AND "deleted_at" IS NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "permanence_participants_event_idx"
  ON "permanence_participants" ("event_id", "last_name");--> statement-breakpoint

-- ── permanence_sessions ─────────────────────────────────────
-- closed_by is "system:permanence" when the lazy auto-close stamped it. There is
-- no scheduler in this API and the premise of the feature is that the crew
-- forgets to close anything, so closure is settled on read.
CREATE TABLE IF NOT EXISTS "permanence_sessions" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "deleted_at" timestamp with time zone,
  "event_id" uuid NOT NULL REFERENCES "events"("id") ON DELETE cascade,
  "opened_at" timestamp with time zone DEFAULT now() NOT NULL,
  "opened_by" text NOT NULL,
  "closed_at" timestamp with time zone,
  "closed_by" text,
  "imported_at" timestamp with time zone,
  "imported_by" text
);--> statement-breakpoint

-- At most one OPEN session per event. Closing frees the slot, so "open the next
-- one" needs no bookkeeping and two staffers taking a payment at the same
-- instant cannot fork two sessions. Same trick as cotisation_batches_open_uniq.
CREATE UNIQUE INDEX IF NOT EXISTS "permanence_sessions_open_uniq"
  ON "permanence_sessions" ("event_id")
  WHERE "closed_at" IS NULL AND "deleted_at" IS NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "permanence_sessions_event_idx"
  ON "permanence_sessions" ("event_id", "opened_at");--> statement-breakpoint

-- ── permanence_payments ─────────────────────────────────────
CREATE TABLE IF NOT EXISTS "permanence_payments" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "deleted_at" timestamp with time zone,
  "session_id" uuid NOT NULL REFERENCES "permanence_sessions"("id") ON DELETE restrict,
  "participant_id" uuid NOT NULL REFERENCES "permanence_participants"("id") ON DELETE restrict,
  "amount" numeric(10,2) NOT NULL,
  "payment_method" "payment_method" NOT NULL,
  "paid_at" timestamp with time zone DEFAULT now() NOT NULL,
  "recorded_by" text NOT NULL,
  "notes" text
);--> statement-breakpoint

-- Anti-double-charge: one ACTIVE payment per participant, ever. Voiding soft
-- deletes and frees the slot, which is how a mistyped method or amount is
-- corrected while the session is still open.
CREATE UNIQUE INDEX IF NOT EXISTS "permanence_payments_participant_uniq"
  ON "permanence_payments" ("participant_id")
  WHERE "deleted_at" IS NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "permanence_payments_session_idx"
  ON "permanence_payments" ("session_id");--> statement-breakpoint

-- ── permanence_batches ──────────────────────────────────────
CREATE TABLE IF NOT EXISTS "permanence_batches" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "deleted_at" timestamp with time zone,
  "session_id" uuid NOT NULL REFERENCES "permanence_sessions"("id") ON DELETE cascade,
  "payment_method" "payment_method" NOT NULL,
  "transaction_id" uuid REFERENCES "transactions"("id") ON DELETE set null
);--> statement-breakpoint

-- Partial on deleted_at so an unwound import frees the slot and a corrected
-- session can be re-imported.
CREATE UNIQUE INDEX IF NOT EXISTS "permanence_batches_session_method_uniq"
  ON "permanence_batches" ("session_id", "payment_method")
  WHERE "deleted_at" IS NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "permanence_batches_transaction_idx"
  ON "permanence_batches" ("transaction_id");
