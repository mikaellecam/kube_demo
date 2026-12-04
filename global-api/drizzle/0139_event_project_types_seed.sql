-- Event project types become a list the BDE edits (event_project_types, 0138)
-- instead of the fixed event_project_type enum.
--
-- 1. The seven values the enum had become the starting list, under their
--    dashboard labels, so every existing project keeps its type.
-- 2. Projects point at their type by the old enum value. The enum column is
--    dropped and type_id made NOT NULL in 0140.
--
-- Idempotent: a name already present (live, any case) is never inserted twice.
INSERT INTO "event_project_types" ("name")
SELECT v."name"
FROM (VALUES ('Soirée'), ('Gala'), ('WEI'), ('Conférence'), ('Sport'), ('Voyage'), ('Autre')) AS v("name")
WHERE NOT EXISTS (
  SELECT 1 FROM "event_project_types" t
  WHERE lower(t."name") = lower(v."name") AND t."deleted_at" IS NULL
);--> statement-breakpoint
UPDATE "event_projects" p
SET "type_id" = t."id"
FROM (VALUES
  ('SOIREE', 'Soirée'), ('GALA', 'Gala'), ('WEI', 'WEI'), ('CONFERENCE', 'Conférence'),
  ('SPORT', 'Sport'), ('VOYAGE', 'Voyage'), ('AUTRE', 'Autre')
) AS m("value", "name")
JOIN "event_project_types" t ON lower(t."name") = lower(m."name") AND t."deleted_at" IS NULL
WHERE p."type"::text = m."value" AND p."type_id" IS NULL;
