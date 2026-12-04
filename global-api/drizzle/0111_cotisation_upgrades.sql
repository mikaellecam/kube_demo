-- GENERAL-96: a demi cotisation topped up to full.
--
-- The top-up is a second payment, on its own day and possibly by another
-- method, so it joins that day's compta batch like a new cotisation would. It
-- gets its own table rather than a second `cotisants` row because a cotisation
-- stays ONE row per (student, mandate): `cotisants_student_mandate_uniq`, the
-- rosters joins and the student merge all rely on it.
--
-- Money table: added to the ten-year dump list in ops/backup/bin/dump.sh in the
-- same change.
CREATE TABLE IF NOT EXISTS "cotisation_upgrades" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "cotisant_id" uuid NOT NULL,
  "paid_at" timestamp with time zone NOT NULL,
  "payment_method" "cotisant_payment_method" NOT NULL,
  "amount" numeric(10, 2) NOT NULL,
  "batch_id" uuid,
  "recorded_by" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "cotisation_upgrades" ADD CONSTRAINT "cotisation_upgrades_cotisant_fk"
    FOREIGN KEY ("cotisant_id") REFERENCES "cotisants"("id") ON DELETE RESTRICT;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "cotisation_upgrades" ADD CONSTRAINT "cotisation_upgrades_batch_fk"
    FOREIGN KEY ("batch_id") REFERENCES "cotisation_batches"("id") ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "cotisation_upgrades" ADD CONSTRAINT "cotisation_upgrades_recorded_by_fk"
    FOREIGN KEY ("recorded_by") REFERENCES "user"("id") ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "cotisation_upgrades_cotisant_uniq"
  ON "cotisation_upgrades" ("cotisant_id");--> statement-breakpoint
-- `recompute` and the batch drawer read members by batch.
CREATE INDEX IF NOT EXISTS "cotisation_upgrades_batch_idx"
  ON "cotisation_upgrades" ("batch_id");
