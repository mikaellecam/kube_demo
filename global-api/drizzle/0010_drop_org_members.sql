-- Drop the legacy org_members table. Run AFTER the dashboard rebuild that
-- reads from org_memberships has been deployed and smoke-tested.
--
-- Sanity check first: every active org_members row must already have a
-- corresponding org_memberships row (the 0008 backfill guarantees this, but
-- belt-and-braces).

DO $$
DECLARE
  unmigrated INTEGER;
BEGIN
  SELECT count(*) INTO unmigrated
  FROM "org_members" m
  WHERE m."archived_at" IS NULL
    AND NOT EXISTS (
      SELECT 1
      FROM "org_memberships" om
      JOIN "students" s ON s."id" = om."student_id"
      WHERE om."org_id" = m."org_id"
        AND om."mandate_year" = m."mandate_year"
        AND lower(s."first_name") = lower(m."first_name")
        AND lower(s."last_name") = lower(m."last_name")
    );
  IF unmigrated > 0 THEN
    RAISE EXCEPTION
      'Drop refused: % active org_members rows have no org_memberships counterpart.',
      unmigrated;
  END IF;
END $$;--> statement-breakpoint

DROP TABLE IF EXISTS "org_members";
