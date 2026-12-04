-- A&C meetings: attendance, procurations and quorum, on the table that already
-- records general assemblies.
--
-- `ac_assemblies` started as AGO/AGE/AGM only. It now also carries the conseil
-- d'administration and ordinary bureau and pôle meetings, so an A&C has one
-- place for "when did we meet, who was there, what did we sign". The table keeps
-- its name: it is never rendered, and renaming it would drag the document join,
-- the service, the controllers and the dashboard hooks along for nothing.
--
-- Deliberately still NOT the platform `events` table. A platform event is
-- student-facing, BDE-moderated and published to the mobile app; a meeting is
-- internal to the association. The two are brought back together only for
-- display, by modules/ac-timeline, which merges them in TypeScript.
--
-- `held_on` stays a date and stays the canonical day: it is the sort key, the
-- index, and what mandateCovering() compares against ac_mandates.passation_date
-- (also a date). The time of day is a separate nullable `time`, so the day lives
-- in exactly one column and cannot drift from a parallel timestamp.
--
-- Every ADD COLUMN below is bare and nullable with NO DEFAULT. Postgres 11+
-- materialises a DEFAULT into every existing row, which here would fabricate a
-- start time and a quorum rule for meetings recorded before this feature
-- existed.
--
-- Note what is NOT here: a CHECK that only a POLE meeting carries a pole_id.
-- Drizzle runs every pending migration in a single transaction, and Postgres
-- refuses to use an enum value added by ALTER TYPE ... ADD VALUE until that
-- transaction commits. The rule is enforced in AcAssembliesService instead, and
-- the constraint can be added by any later migration.
--
-- Reversal:
--   DROP TABLE "ac_assembly_attendance";
--   DROP TABLE "ac_quorum_rules";
--   DROP TYPE "ac_attendance_status";
--   ALTER TABLE "ac_assemblies"
--     DROP CONSTRAINT "ac_assemblies_quorum_pair_chk",
--     DROP CONSTRAINT "ac_assemblies_id_org_uniq",
--     DROP COLUMN "pole_id", DROP COLUMN "start_time", DROP COLUMN "end_time",
--     DROP COLUMN "location", DROP COLUMN "quorum_numerator",
--     DROP COLUMN "quorum_denominator";
--   -- the three ac_assembly_kind values cannot be removed; Postgres has no
--   -- ALTER TYPE ... DROP VALUE. They are inert once unused.

ALTER TYPE "public"."ac_assembly_kind" ADD VALUE IF NOT EXISTS 'CA';--> statement-breakpoint
ALTER TYPE "public"."ac_assembly_kind" ADD VALUE IF NOT EXISTS 'BUREAU';--> statement-breakpoint
ALTER TYPE "public"."ac_assembly_kind" ADD VALUE IF NOT EXISTS 'POLE';--> statement-breakpoint

-- A brand new type, so unlike the values above its labels ARE usable in this
-- same transaction (the restriction applies to ALTER TYPE on an existing type).
DO $$ BEGIN
  CREATE TYPE "public"."ac_attendance_status" AS ENUM ('PRESENT', 'ABSENT', 'EXCUSE');
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint

-- ── ac_assemblies: time of day, place, pôle, quorum ─────────
ALTER TABLE "ac_assemblies" ADD COLUMN IF NOT EXISTS "pole_id" uuid REFERENCES "ac_poles"("id") ON DELETE NO ACTION;--> statement-breakpoint
ALTER TABLE "ac_assemblies" ADD COLUMN IF NOT EXISTS "start_time" time;--> statement-breakpoint
ALTER TABLE "ac_assemblies" ADD COLUMN IF NOT EXISTS "end_time" time;--> statement-breakpoint
ALTER TABLE "ac_assemblies" ADD COLUMN IF NOT EXISTS "location" text;--> statement-breakpoint
ALTER TABLE "ac_assemblies" ADD COLUMN IF NOT EXISTS "quorum_numerator" smallint;--> statement-breakpoint
ALTER TABLE "ac_assemblies" ADD COLUMN IF NOT EXISTS "quorum_denominator" smallint;--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "ac_assemblies_pole_idx" ON "ac_assemblies" ("pole_id");--> statement-breakpoint

-- A quorum is a fraction or it is nothing. Half a rule would render as a ratio
-- against a null and read as "not quorate" rather than "no rule recorded".
ALTER TABLE "ac_assemblies" DROP CONSTRAINT IF EXISTS "ac_assemblies_quorum_pair_chk";--> statement-breakpoint
ALTER TABLE "ac_assemblies" ADD CONSTRAINT "ac_assemblies_quorum_pair_chk" CHECK (
  ("quorum_numerator" IS NULL AND "quorum_denominator" IS NULL)
  OR ("quorum_numerator" IS NOT NULL AND "quorum_denominator" > 0 AND "quorum_numerator" <= "quorum_denominator")
);--> statement-breakpoint

-- Trivially satisfied (id is the PK). Exists only as the target of
-- ac_assembly_attendance's composite FK.
ALTER TABLE "ac_assemblies" DROP CONSTRAINT IF EXISTS "ac_assemblies_id_org_uniq";--> statement-breakpoint
ALTER TABLE "ac_assemblies" ADD CONSTRAINT "ac_assemblies_id_org_uniq" UNIQUE ("id", "org_id");--> statement-breakpoint

-- ── ac_quorum_rules ────────────────────────────────────────
-- The org's defaults, read from its own statuts. Copied onto a meeting at
-- creation and never read back, so editing a rule cannot change the verdict on
-- a meeting already held.
CREATE TABLE IF NOT EXISTS "ac_quorum_rules" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "deleted_at" timestamp with time zone,
  "org_id" uuid NOT NULL REFERENCES "organizations"("id") ON DELETE CASCADE,
  "kind" "public"."ac_assembly_kind" NOT NULL,
  "numerator" smallint NOT NULL,
  "denominator" smallint NOT NULL,
  CONSTRAINT "ac_quorum_rules_fraction_chk" CHECK ("denominator" > 0 AND "numerator" > 0 AND "numerator" <= "denominator")
);--> statement-breakpoint

-- Partial: a soft-deleted rule must not keep reserving its (org, kind) slot, or
-- an org that removed a rule could never set one again. Same lesson as the
-- roster lockout in 0054.
CREATE UNIQUE INDEX IF NOT EXISTS "ac_quorum_rules_org_kind_uniq" ON "ac_quorum_rules" ("org_id", "kind") WHERE "deleted_at" IS NULL;--> statement-breakpoint

-- ── ac_assembly_attendance ─────────────────────────────────
-- One line of a feuille de présence. Keyed on the membership, not the student:
-- the membership carries the org and the mandate, and the electorate a quorum is
-- measured against is the roster OF THAT MANDATE.
--
-- No deleted_at, deliberately, following ac_member_roles: a présence is a toggle
-- and clearing a line is a real DELETE. audit_logs still records the writes.
--
-- org_id and mandate_year are denormalised off the membership and held honest by
-- composite FKs rather than a service check. An A&C bypasses GrantGuard, so
-- @AllowGroups is its only gate and GroupsGuard fails open; this makes a
-- cross-org or wrong-mandate line unrepresentable rather than merely unreachable.
-- The proxy FK is skipped by MATCH SIMPLE when the column is NULL, which is
-- exactly the semantics wanted for an optional procuration.
CREATE TABLE IF NOT EXISTS "ac_assembly_attendance" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "assembly_id" uuid NOT NULL REFERENCES "ac_assemblies"("id") ON DELETE CASCADE,
  "membership_id" uuid NOT NULL REFERENCES "org_memberships"("id") ON DELETE CASCADE,
  "org_id" uuid NOT NULL REFERENCES "organizations"("id") ON DELETE CASCADE,
  "mandate_year" text NOT NULL,
  "status" "public"."ac_attendance_status" NOT NULL,
  "represented_by_membership_id" uuid REFERENCES "org_memberships"("id") ON DELETE SET NULL,
  "recorded_by" text REFERENCES "user"("id") ON DELETE SET NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "ac_assembly_attendance_uniq" UNIQUE ("assembly_id", "membership_id"),
  CONSTRAINT "ac_assembly_attendance_assembly_org_fk"
    FOREIGN KEY ("assembly_id", "org_id") REFERENCES "ac_assemblies"("id", "org_id"),
  CONSTRAINT "ac_assembly_attendance_membership_org_mandate_fk"
    FOREIGN KEY ("membership_id", "org_id", "mandate_year")
    REFERENCES "org_memberships"("id", "org_id", "mandate_year"),
  CONSTRAINT "ac_assembly_attendance_proxy_org_mandate_fk"
    FOREIGN KEY ("represented_by_membership_id", "org_id", "mandate_year")
    REFERENCES "org_memberships"("id", "org_id", "mandate_year"),
  -- Somebody in the room represents nobody but themselves. A pouvoir is what a
  -- member who is away gives, so it may only sit on an ABSENT or EXCUSE row.
  -- Representation is a separate column rather than a fourth status value:
  -- "absent excusé, pouvoir donné à X" is the most common line on a real PV, and
  -- one enum would force a choice between recording the excuse and the pouvoir.
  CONSTRAINT "ac_assembly_attendance_proxy_status_chk"
    CHECK ("represented_by_membership_id" IS NULL OR "status" <> 'PRESENT'),
  CONSTRAINT "ac_assembly_attendance_self_proxy_chk"
    CHECK ("represented_by_membership_id" IS DISTINCT FROM "membership_id")
);--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "ac_assembly_attendance_assembly_idx" ON "ac_assembly_attendance" ("assembly_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ac_assembly_attendance_membership_idx" ON "ac_assembly_attendance" ("membership_id");--> statement-breakpoint
-- The ON DELETE SET NULL on the proxy column scans this table when a membership
-- is hard-deleted; without the index that is a seq scan per GDPR erasure.
CREATE INDEX IF NOT EXISTS "ac_assembly_attendance_proxy_idx" ON "ac_assembly_attendance" ("represented_by_membership_id");
