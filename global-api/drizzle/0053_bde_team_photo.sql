-- BDE team photos (modules/bde) — the "Découvre l'équipe BDE" app screen reuses
-- the existing pôles + their members; the only new data is an optional team
-- photo per pôle. Authored under the dashboard Application umbrella. Greenfield
-- column add; no backfill.

ALTER TABLE "bde_poles" ADD COLUMN IF NOT EXISTS "photo_url" text;
