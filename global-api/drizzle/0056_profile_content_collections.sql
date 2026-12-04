-- Two new info_content collections for the PROFILE-page nested pages, alongside
-- the existing main-menu collections (avantages, guides, international, chants):
--   pourquoi-cotiser → "Pourquoi cotiser ?"
--   avantages-carte  → "Les avantages de la carte BDE"
-- Additive enum change only — no table or data change. Hand-written (db:generate
-- is broken for this project); journal entry added manually to meta/_journal.json.
--
-- ALTER TYPE ... ADD VALUE is safe inside drizzle's migration transaction on
-- PostgreSQL 12+ because the new values are not USED in this same migration.

ALTER TYPE "public"."info_content_collection" ADD VALUE IF NOT EXISTS 'pourquoi-cotiser';--> statement-breakpoint
ALTER TYPE "public"."info_content_collection" ADD VALUE IF NOT EXISTS 'avantages-carte';
