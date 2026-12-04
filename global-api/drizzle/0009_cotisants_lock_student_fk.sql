-- Lock the cotisants FK + drop the legacy identity columns.
--
-- Pre-condition: 0008_backfill_identity has run successfully and every active
-- cotisant has student_id set.

ALTER TABLE "cotisants" ALTER COLUMN "student_id" SET NOT NULL;--> statement-breakpoint

DROP INDEX IF EXISTS "cotisants_name_mandate_uniq";--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS "cotisants_student_mandate_uniq"
  ON "cotisants" ("student_id", "mandate_year")
  WHERE "archived_at" IS NULL;--> statement-breakpoint

ALTER TABLE "cotisants" DROP COLUMN IF EXISTS "first_name";--> statement-breakpoint
ALTER TABLE "cotisants" DROP COLUMN IF EXISTS "last_name";--> statement-breakpoint
ALTER TABLE "cotisants" DROP COLUMN IF EXISTS "email";--> statement-breakpoint
ALTER TABLE "cotisants" DROP COLUMN IF EXISTS "promotion";--> statement-breakpoint
ALTER TABLE "cotisants" DROP COLUMN IF EXISTS "filiere_id";
