-- Add bde_email column to students for linking BDE dashboard accounts
-- to student records. Nullable, unique (partial index).
ALTER TABLE "students" ADD COLUMN IF NOT EXISTS "bde_email" text;--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS "students_bde_email_uniq"
  ON "students" ("bde_email")
  WHERE "bde_email" IS NOT NULL;
