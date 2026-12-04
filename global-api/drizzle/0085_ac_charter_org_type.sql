-- Two charters: one for the clubs, one for the associations.
--
-- 0079 modelled the blank charter as ONE global document. The version counter
-- was global (`max(version) + 1` over the whole table) and
-- `ac_charter_templates_current_uniq` was a one-row partial unique on the
-- constant (1), so at most one template could ever be in force platform-wide.
-- Uploading a club charter alongside an association one therefore numbered it
-- "v2" of a single series, and publishing it superseded the association's.
--
-- `org_type` makes the type part of a template's identity rather than a filter
-- on it: both indexes are re-scoped to it, so each type carries its own version
-- series and its own template in force. `charter-facts` joins this column
-- straight against `organizations.type`, which is why the existing
-- `organization_type` enum is reused rather than a narrower one of its own:
-- Postgres has no equality operator between two distinct enum types. The CHECK
-- carries the narrowing instead, since the UMBRELLA row is the BDE and signs
-- nothing.
--
-- Clubs become subject to the same rule as associations from this migration on
-- (`computeCharterStatus` now excludes UMBRELLA only), but nothing changes for
-- them until the BDE publishes a CLUB template: with none in force the join
-- finds no row and every club stays NOT_APPLICABLE. Same rollout property 0079
-- had, one type at a time.
--
-- BACKFILL: every existing row is an association charter, which is what the
-- feature shipped as. The column is added BARE and backfilled, never with a
-- DEFAULT: on Postgres 11+ ADD COLUMN ... DEFAULT writes the value into every
-- existing row, and a DEFAULT left in place afterwards would silently file the
-- next club template as an association one.
--
-- ROLLBACK:
--   DROP INDEX  "ac_charter_templates_version_uniq", "ac_charter_templates_current_uniq";
--   ALTER TABLE "ac_charter_templates" DROP CONSTRAINT "ac_charter_templates_org_type_check";
--   ALTER TABLE "ac_charter_templates" DROP COLUMN "org_type";
--   then recreate the two 0079 indexes ((version) and ((1))). Any CLUB template
--   must be deleted first: restoring the one-row unique over a table holding one
--   published template per type fails.

ALTER TABLE "ac_charter_templates"
  ADD COLUMN IF NOT EXISTS "org_type" "public"."organization_type";--> statement-breakpoint

UPDATE "ac_charter_templates" SET "org_type" = 'ASSOCIATION' WHERE "org_type" IS NULL;--> statement-breakpoint

ALTER TABLE "ac_charter_templates"
  ALTER COLUMN "org_type" SET NOT NULL;--> statement-breakpoint

DO $$ BEGIN
  ALTER TABLE "ac_charter_templates"
    ADD CONSTRAINT "ac_charter_templates_org_type_check" CHECK ("org_type" <> 'UMBRELLA');
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint

-- Per type, so the first club charter is v1 and not v2 of the associations'.
DROP INDEX IF EXISTS "ac_charter_templates_version_uniq";--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "ac_charter_templates_version_uniq"
  ON "ac_charter_templates" ("org_type", "version") WHERE "deleted_at" IS NULL;--> statement-breakpoint

-- One template in force PER TYPE. The status query joins this table on
-- `org_type` alone, so a second published row of the same type would fan the
-- join out and double every affected organization's status.
DROP INDEX IF EXISTS "ac_charter_templates_current_uniq";--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "ac_charter_templates_current_uniq"
  ON "ac_charter_templates" ("org_type")
  WHERE "published_at" IS NOT NULL AND "superseded_at" IS NULL AND "deleted_at" IS NULL;
