-- Remove the unused personal_email column from students.
ALTER TABLE "students" DROP COLUMN IF EXISTS "personal_email";
