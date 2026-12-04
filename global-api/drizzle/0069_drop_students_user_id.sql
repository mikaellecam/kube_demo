-- Drop the 1:1 login link now that `student_identities` is authoritative.
--
-- 0068 created the join table and backfilled it from BOTH old channels
-- (`students.user_id` and `students.bde_email`), then the service layer moved
-- over: `findIdByAuthUser`, `MeController`, the resolver's match/claim, the
-- `claimed` filter, the `isClaimed` DTO flag and the push audience all read
-- identities now. Nothing reads these two columns any more, so they go.
--
-- `students.bde_email` STAYS. It is no longer a resolution key — that was the
-- takeover primitive — but it remains the BDE contact address shown on the fiche
-- and matched by the student typeahead.
--
-- Guard first: refuse to drop while any live link exists only in the old column.
-- If this fires, 0068's backfill missed rows (most likely because the login's
-- `user` row had been flagged `is_role_account`, which the backfill skips on
-- purpose) and dropping now would lose them.
DO $$
DECLARE
  orphaned integer;
BEGIN
  SELECT count(*) INTO orphaned
  FROM "students" s
  WHERE s."user_id" IS NOT NULL
    AND s."archived_at" IS NULL
    AND NOT EXISTS (
      SELECT 1 FROM "student_identities" si
      WHERE si."student_id" = s."id" AND si."revoked_at" IS NULL
    );
  IF orphaned > 0 THEN
    RAISE EXCEPTION
      'Refusing to drop students.user_id: % live rows are linked only by the old column. Re-check the 0068 backfill.',
      orphaned;
  END IF;
END $$;
--> statement-breakpoint

DROP INDEX IF EXISTS "students_user_id_uniq";--> statement-breakpoint
ALTER TABLE "students" DROP COLUMN IF EXISTS "user_id";--> statement-breakpoint
ALTER TABLE "students" DROP COLUMN IF EXISTS "claimed_at";
