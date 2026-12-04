-- Add CARTE_BANCAIRE to the payment method enum and introduce
-- a cotisation_type (FULL / DEMI) column.

ALTER TYPE "public"."cotisant_payment_method" ADD VALUE IF NOT EXISTS 'CARTE_BANCAIRE';--> statement-breakpoint

DO $$ BEGIN
  CREATE TYPE "public"."cotisation_type" AS ENUM ('FULL', 'DEMI');
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint

ALTER TABLE "cotisants"
  ADD COLUMN IF NOT EXISTS "cotisation_type" "public"."cotisation_type";
