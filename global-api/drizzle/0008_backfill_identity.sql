-- DATA migration: backfill students + org_memberships + cotisants.student_id
-- from the legacy cotisants and org_members tables.
--
-- Run as a single transaction. Aborts if any cotisant ends up without a
-- student link — the deploy runbook reviews that case manually before
-- rerunning.
--
-- Adds the `student_id` column to `cotisants` as NULLABLE here. Migration
-- 0009 locks it NOT NULL and drops the legacy identity columns.
--
-- NOTE: lower()-only comparison; accents and unicode-normal-form variants are
-- handled by the application's `normalize_name()` going forward. Anything
-- the SQL backfill collapses incorrectly (rare homonyms, twins) requires
-- manual merge afterwards via /api/students/:keepId/merge.

BEGIN;

-- 1. Cotisants with a known email → find-or-create student by school_email.
INSERT INTO "students" (
  "first_name", "last_name", "normalized_full_name", "school_email",
  "filiere_id", "promotion", "created_via", "created_at", "updated_at"
)
SELECT
  c."first_name",
  c."last_name",
  lower(trim(c."first_name")) || '|' || lower(trim(c."last_name")),
  lower(c."email"),
  c."filiere_id",
  c."promotion",
  'IMPORT'::student_created_via,
  c."created_at",
  now()
FROM "cotisants" c
WHERE c."email" IS NOT NULL AND c."archived_at" IS NULL
ON CONFLICT ("school_email") DO NOTHING;--> statement-breakpoint

-- 2. Cotisants without an email → find-or-create by (normalized name, filiere, promo).
INSERT INTO "students" (
  "first_name", "last_name", "normalized_full_name",
  "filiere_id", "promotion", "created_via", "created_at", "updated_at"
)
SELECT
  c."first_name",
  c."last_name",
  lower(trim(c."first_name")) || '|' || lower(trim(c."last_name")),
  c."filiere_id",
  c."promotion",
  'IMPORT'::student_created_via,
  c."created_at",
  now()
FROM "cotisants" c
WHERE c."email" IS NULL
  AND c."archived_at" IS NULL
  AND NOT EXISTS (
    SELECT 1 FROM "students" s
    WHERE s."normalized_full_name" = lower(trim(c."first_name")) || '|' || lower(trim(c."last_name"))
      AND coalesce(s."filiere_id"::text, '') = coalesce(c."filiere_id"::text, '')
      AND coalesce(s."promotion", '') = coalesce(c."promotion", '')
  );--> statement-breakpoint

-- 3. Org members with an email → find-or-create student.
INSERT INTO "students" (
  "first_name", "last_name", "normalized_full_name", "school_email",
  "filiere_id", "promotion", "created_via", "created_at", "updated_at"
)
SELECT
  m."first_name",
  m."last_name",
  lower(trim(m."first_name")) || '|' || lower(trim(m."last_name")),
  lower(m."email"),
  m."filiere_id",
  m."promotion",
  'IMPORT'::student_created_via,
  m."created_at",
  now()
FROM "org_members" m
WHERE m."email" IS NOT NULL AND m."archived_at" IS NULL
ON CONFLICT ("school_email") DO NOTHING;--> statement-breakpoint

-- 4. Org members without an email.
INSERT INTO "students" (
  "first_name", "last_name", "normalized_full_name",
  "filiere_id", "promotion", "created_via", "created_at", "updated_at"
)
SELECT
  m."first_name",
  m."last_name",
  lower(trim(m."first_name")) || '|' || lower(trim(m."last_name")),
  m."filiere_id",
  m."promotion",
  'IMPORT'::student_created_via,
  m."created_at",
  now()
FROM "org_members" m
WHERE m."email" IS NULL
  AND m."archived_at" IS NULL
  AND NOT EXISTS (
    SELECT 1 FROM "students" s
    WHERE s."normalized_full_name" = lower(trim(m."first_name")) || '|' || lower(trim(m."last_name"))
      AND coalesce(s."filiere_id"::text, '') = coalesce(m."filiere_id"::text, '')
      AND coalesce(s."promotion", '') = coalesce(m."promotion", '')
  );--> statement-breakpoint

-- 5. Build org_memberships rows from each surviving org_members row.
INSERT INTO "org_memberships" (
  "student_id", "org_id", "mandate_year", "role_in_org",
  "created_by", "created_at", "updated_at"
)
SELECT
  s."id",
  m."org_id",
  m."mandate_year",
  m."role_in_org",
  m."created_by",
  m."created_at",
  now()
FROM "org_members" m
JOIN "students" s
  ON  (m."email" IS NOT NULL AND s."school_email" = lower(m."email"))
   OR (m."email" IS NULL
       AND s."normalized_full_name" = lower(trim(m."first_name")) || '|' || lower(trim(m."last_name"))
       AND coalesce(s."filiere_id"::text, '') = coalesce(m."filiere_id"::text, '')
       AND coalesce(s."promotion", '') = coalesce(m."promotion", ''))
WHERE m."archived_at" IS NULL
ON CONFLICT ("student_id", "org_id", "mandate_year") DO NOTHING;--> statement-breakpoint

-- 6. Add the FK column on cotisants (still nullable; locked NOT NULL in 0009).
ALTER TABLE "cotisants"
  ADD COLUMN IF NOT EXISTS "student_id" uuid REFERENCES "students"("id") ON DELETE RESTRICT;--> statement-breakpoint

-- 7. Wire each cotisant to its student row.
UPDATE "cotisants" c
SET "student_id" = s."id"
FROM "students" s
WHERE c."student_id" IS NULL
  AND c."archived_at" IS NULL
  AND (
    (c."email" IS NOT NULL AND s."school_email" = lower(c."email"))
    OR (c."email" IS NULL
        AND s."normalized_full_name" = lower(trim(c."first_name")) || '|' || lower(trim(c."last_name"))
        AND coalesce(s."filiere_id"::text, '') = coalesce(c."filiere_id"::text, '')
        AND coalesce(s."promotion", '') = coalesce(c."promotion", ''))
  );--> statement-breakpoint

-- 8. Verification. Refuses to commit when any active cotisant is still
--    unlinked — the runbook lists them for human review.
DO $$
DECLARE
  unlinked INTEGER;
BEGIN
  SELECT count(*) INTO unlinked
  FROM "cotisants"
  WHERE "student_id" IS NULL AND "archived_at" IS NULL;
  IF unlinked > 0 THEN
    RAISE EXCEPTION 'Backfill incomplete: % active cotisants without a student link. Review and rerun.', unlinked;
  END IF;
END $$;

COMMIT;
