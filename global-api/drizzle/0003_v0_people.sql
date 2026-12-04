-- V0 People migration — cotisants ledger + A&C rosters (V0 §7.4, §7.5)
--
-- NOTE: hand-written for the same reason as 0002 (drizzle-kit generate is
-- interactive). Next `bun run db:generate` will re-propose these changes;
-- delete that duplicate migration but keep its regenerated snapshot.

DO $$ BEGIN
  CREATE TYPE "public"."cotisant_payment_method" AS ENUM(
    'CASH', 'LYDIA', 'VIREMENT', 'SUMUP', 'ESPECES', 'OTHER'
  );
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "cotisants" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "first_name" text NOT NULL,
  "last_name" text NOT NULL,
  "email" text,
  "promotion" text,
  "filiere" text,
  "mandate_year" text NOT NULL,
  "paid_at" timestamp with time zone,
  "payment_method" "public"."cotisant_payment_method",
  "paid_via_transaction_id" uuid,
  "recorded_by" text REFERENCES "user"("id") ON DELETE SET NULL,
  "notes" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "archived_at" timestamp with time zone
);--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS "cotisants_name_mandate_uniq"
  ON "cotisants" ("first_name", "last_name", "mandate_year");--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "cotisants_mandate_idx" ON "cotisants" ("mandate_year");--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "org_members" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "org_id" uuid NOT NULL REFERENCES "organizations"("id") ON DELETE CASCADE,
  "first_name" text NOT NULL,
  "last_name" text NOT NULL,
  "email" text,
  "promotion" text,
  "filiere" text,
  "mandate_year" text NOT NULL,
  "role_in_org" text,
  "created_by" text REFERENCES "user"("id") ON DELETE SET NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "archived_at" timestamp with time zone
);--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS "org_members_org_name_mandate_uniq"
  ON "org_members" ("org_id", "first_name", "last_name", "mandate_year");
