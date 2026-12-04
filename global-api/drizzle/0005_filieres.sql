-- École > Filières migration.
-- Promotes the previously free-text `filiere` column on cotisants and
-- org_members to FK references against a new `filieres` table managed
-- under "Administration > École" by BDI.
--
-- Migration steps:
--   1. Create the filiere_program_type enum and filieres table
--   2. Add filiere_id columns (nullable FK) to cotisants and org_members
--   3. Seed filieres from distinct existing string values (default
--      program type FISE; BDI fixes FISA splits afterwards in the UI)
--   4. Rewire each row's filiere_id to the seeded filiere
--   5. Drop the legacy `filiere` text columns

DO $$ BEGIN
  CREATE TYPE "public"."filiere_program_type" AS ENUM ('FISE', 'FISA');
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "filieres" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "deleted_at" timestamp with time zone,
  "name" text NOT NULL,
  "code" text,
  "program_type" "public"."filiere_program_type" NOT NULL,
  "archived_at" timestamp with time zone
);--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS "filieres_name_program_uniq"
  ON "filieres" ("name", "program_type");--> statement-breakpoint

ALTER TABLE "cotisants"
  ADD COLUMN IF NOT EXISTS "filiere_id" uuid
  REFERENCES "filieres"("id") ON DELETE SET NULL;--> statement-breakpoint

ALTER TABLE "org_members"
  ADD COLUMN IF NOT EXISTS "filiere_id" uuid
  REFERENCES "filieres"("id") ON DELETE SET NULL;--> statement-breakpoint

-- Seed: pull every distinct, non-empty filière string from both source
-- tables and insert as a filiere row (default program type FISE).
INSERT INTO "filieres" ("name", "program_type")
SELECT DISTINCT trim(filiere) AS name, 'FISE'::filiere_program_type
FROM (
  SELECT filiere FROM "cotisants" WHERE filiere IS NOT NULL AND trim(filiere) <> ''
  UNION
  SELECT filiere FROM "org_members" WHERE filiere IS NOT NULL AND trim(filiere) <> ''
) AS distinct_values
ON CONFLICT ("name", "program_type") DO NOTHING;--> statement-breakpoint

UPDATE "cotisants" c
SET "filiere_id" = f."id"
FROM "filieres" f
WHERE c."filiere" IS NOT NULL
  AND trim(c."filiere") = f."name"
  AND f."program_type" = 'FISE';--> statement-breakpoint

UPDATE "org_members" m
SET "filiere_id" = f."id"
FROM "filieres" f
WHERE m."filiere" IS NOT NULL
  AND trim(m."filiere") = f."name"
  AND f."program_type" = 'FISE';--> statement-breakpoint

ALTER TABLE "cotisants" DROP COLUMN IF EXISTS "filiere";--> statement-breakpoint
ALTER TABLE "org_members" DROP COLUMN IF EXISTS "filiere";
