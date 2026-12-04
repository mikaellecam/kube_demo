CREATE TYPE "public"."cotisation_payment_kind" AS ENUM('UPGRADE', 'DOUBLON');--> statement-breakpoint
DROP INDEX "cotisation_upgrades_cotisant_uniq";--> statement-breakpoint
ALTER TABLE "cotisation_upgrades" ADD COLUMN "kind" "cotisation_payment_kind" DEFAULT 'UPGRADE' NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "cotisation_upgrades_cotisant_uniq" ON "cotisation_upgrades" USING btree ("cotisant_id") WHERE "kind" = 'UPGRADE';