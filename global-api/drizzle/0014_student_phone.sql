-- Add phone number column to students table.
ALTER TABLE "students" ADD COLUMN IF NOT EXISTS "phone" text;
