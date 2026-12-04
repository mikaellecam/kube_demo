-- The charter clocks become BDE-controlled, and start OFF: no validity, no
-- grace, no onboarding runway until someone sets one. Bare columns, no DEFAULT:
-- a DEFAULT would fill the existing row (see the ADD COLUMN DEFAULT trap) and
-- silently reinstate the hardcoded 365/30/60 this replaces.
ALTER TABLE "app_settings" ADD COLUMN IF NOT EXISTS "charter_validity_days" integer;
ALTER TABLE "app_settings" ADD COLUMN IF NOT EXISTS "charter_grace_days" integer;
ALTER TABLE "app_settings" ADD COLUMN IF NOT EXISTS "charter_onboarding_days" integer;
