-- One person, many logins.
--
-- A BDE member holds two or three Authentik accounts: a student address
-- (@insa-hdf.fr, used by the mobile app), a personal BDE address
-- (@bde-insa-hdf.com, used by the dashboard), and sometimes a shared position
-- address. Authentik users have exactly one `email` and no alias concept, so
-- these are irreducibly separate `user` rows.
--
-- Until now a person was linked to a login by the 1:1 `students.user_id`
-- column, with `students.bde_email` bolted on as a second, email-string-based
-- channel. That caps out at two identities and resolves inconsistently: a BDE
-- member was "Fantôme" forever after dashboard onboarding (nothing on the
-- staff path can write `user_id` — the auto-claim runs only for the STUDENTS
-- group), and signing into mobile minted a SECOND students row, so onboarding
-- ran again as if they were new.
--
-- This migration adds the join table and backfills it from both existing
-- channels. It deliberately does NOT drop `students.user_id` / `claimed_at` —
-- the code still reads them at this point. 0069 drops them once it doesn't.
--
-- Role accounts are excluded by construction: `bdi@` is handed to the next BDI
-- each mandate and `a&c-account`s are shared across a bureau, so linking either
-- to a person would hand their successor that person's card and cotisation.

BEGIN;

-- 1. Role/service accounts. App-owned and NOT a better-auth additionalField,
--    so no OIDC claim can write it (same protection as "disabledAt").
ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "is_role_account" boolean NOT NULL DEFAULT false;--> statement-breakpoint

COMMENT ON COLUMN "user"."is_role_account" IS
  'This login is a position, not a person (bdi@, a&c-account). May authenticate and hold grants, but may never be linked to a students row.';--> statement-breakpoint

UPDATE "user"
SET "is_role_account" = true
WHERE "orgId" IS NOT NULL
   OR lower("email") = 'bdi@bde-insa-hdf.com';--> statement-breakpoint

-- 2. The join table.
CREATE TYPE "student_identity_kind" AS ENUM ('STUDENT', 'STAFF');--> statement-breakpoint
CREATE TYPE "student_identity_linked_via" AS ENUM ('AUTHENTIK_CLAIM', 'SELF_SERVICE', 'ADMIN', 'MIGRATION');--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "student_identities" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "student_id" uuid NOT NULL REFERENCES "students"("id") ON DELETE CASCADE,
  "user_id" text NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  "kind" "student_identity_kind" NOT NULL,
  "linked_via" "student_identity_linked_via" NOT NULL,
  "linked_by" text REFERENCES "user"("id") ON DELETE SET NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "revoked_at" timestamp with time zone
);--> statement-breakpoint

-- PARTIAL unique, and the predicate is load-bearing — see 0054. Archiving a
-- student is a soft delete; if the archived person's identity kept reserving
-- user_id, their next sign-in would collide on the auto-claim's INSERT and the
-- error would be swallowed, leaving them with no profile. Revoking instead of
-- reserving lets a returning person re-link the same login.
CREATE UNIQUE INDEX IF NOT EXISTS "student_identities_user_uniq"
  ON "student_identities" ("user_id")
  WHERE "revoked_at" IS NULL;--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "student_identities_student_idx"
  ON "student_identities" ("student_id");--> statement-breakpoint

-- 3. Backfill from students.user_id (the STUDENT channel).
--    An archived student's identity is inserted already revoked, so it does not
--    reserve the login. That mirrors what the old PARTIAL unique on
--    students.user_id did, and is what keeps the 0054 fix intact.
INSERT INTO "student_identities" ("student_id", "user_id", "kind", "linked_via", "created_at", "revoked_at")
SELECT s."id", s."user_id", 'STUDENT', 'MIGRATION',
       COALESCE(s."claimed_at", s."created_at"), s."archived_at"
FROM "students" s
JOIN "user" u ON u."id" = s."user_id"
WHERE s."user_id" IS NOT NULL
  AND u."is_role_account" = false;--> statement-breakpoint

-- 4. Backfill from students.bde_email (the STAFF channel). Stored lowercased by
--    complete-profile. Skips role accounts and any login already inserted above.
INSERT INTO "student_identities" ("student_id", "user_id", "kind", "linked_via", "created_at")
SELECT s."id", u."id", 'STAFF', 'MIGRATION', s."created_at"
FROM "students" s
JOIN "user" u ON lower(u."email") = s."bde_email"
WHERE s."bde_email" IS NOT NULL
  AND s."archived_at" IS NULL
  AND u."is_role_account" = false
  AND NOT EXISTS (
    SELECT 1 FROM "student_identities" si
    WHERE si."user_id" = u."id" AND si."revoked_at" IS NULL
  );--> statement-breakpoint

-- 5. Retract the bdi@ link. Live bad data: the position account was run through
--    dashboard onboarding, which bound it to a real person's student row. Step 1
--    already flagged it, so step 4 never made it an identity; this clears the
--    column it was written to.
UPDATE "students"
SET "bde_email" = NULL, "updated_at" = now()
WHERE lower("bde_email") = 'bdi@bde-insa-hdf.com';--> statement-breakpoint

-- 6. Commit-blocking verification gate (same pattern as 0008): every non-role
--    students.user_id must have produced exactly one identity row.
DO $$
DECLARE
  missing integer;
BEGIN
  SELECT count(*) INTO missing
  FROM "students" s
  JOIN "user" u ON u."id" = s."user_id"
  WHERE s."user_id" IS NOT NULL
    AND u."is_role_account" = false
    AND NOT EXISTS (
      SELECT 1 FROM "student_identities" si
      WHERE si."student_id" = s."id" AND si."user_id" = s."user_id"
    );
  IF missing > 0 THEN
    RAISE EXCEPTION 'student_identities backfill incomplete: % students.user_id rows have no identity row.', missing;
  END IF;
END $$;

COMMIT;
