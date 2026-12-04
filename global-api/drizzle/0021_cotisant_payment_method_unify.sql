-- Unify the cotisant payment-method enum with the transaction one. The two
-- enums were diverging — cotisants had CASH (a synonym of ESPECES) and
-- CARTE_BANCAIRE (a synonym of CARTE). Drop the duplicates after backfill so
-- a future cotisant ↔ transaction link can't drift.
--
-- New enum value set:
--   CARTE, VIREMENT, LYDIA, SUMUP, ESPECES, OTHER
-- (OTHER stays — V0 spec keeps it as a catch-all for cotisants paid in ways
--  the bank doesn't see; transactions don't need it because every transaction
--  originates from a known channel.)

CREATE TYPE "public"."cotisant_payment_method_new" AS ENUM (
  'CARTE', 'VIREMENT', 'LYDIA', 'SUMUP', 'ESPECES', 'OTHER'
);--> statement-breakpoint

ALTER TABLE "cotisants"
  ALTER COLUMN "payment_method" TYPE "public"."cotisant_payment_method_new"
  USING (
    CASE "payment_method"::text
      WHEN 'CASH' THEN 'ESPECES'
      WHEN 'CARTE_BANCAIRE' THEN 'CARTE'
      ELSE "payment_method"::text
    END
  )::"public"."cotisant_payment_method_new";--> statement-breakpoint

DROP TYPE "public"."cotisant_payment_method";--> statement-breakpoint

ALTER TYPE "public"."cotisant_payment_method_new" RENAME TO "cotisant_payment_method";
