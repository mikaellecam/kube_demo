-- A&C roster structure: bureau, pôles, CA, alumni.
--
-- An association or club is a real organisation and the platform could not
-- express it: a roster was one flat list whose role was the free-text
-- `org_memberships.role_in_org`, so "Président", "president" and "Prez" were
-- three different things and no query could ask who runs what.
--
-- Four tables. `ac_roles` is a PER-ORG catalogue (not the BDE's single global
-- `bde_roles`), seeded with eleven defaults so renaming, reordering and adding
-- are safe and local. `ac_poles` are the teams. `ac_member_roles` is the
-- assignment, and `ac_alumni` records who left.
--
-- The one structural break from the BDE model is that `ac_poles` has NO
-- `is_bureau` flag: the bureau is the set of BUREAU-scope assignments, which
-- carry `pole_id IS NULL`. That is exactly what makes "a member of the roster
-- with no pôle at all" expressible, which `bde_pole_members.pole_id NOT NULL`
-- never could.
--
-- THE CA IS DERIVED, never stored: it is every assignment whose role carries
-- `in_ca`. `in_ca` is a declared flag rather than an inference from `sort_order`
-- on purpose, because sort order is a catalogue property: a pôle staffed with a
-- Vice Responsable and no Responsable would otherwise put the Vice on the CA,
-- and dragging a list into a new order would silently move governance.
--
-- `ac_member_roles` carries four columns denormalised off the membership and the
-- role (`org_id`, `mandate_year`, `scope`, `officer_kind`). Each is held honest
-- by a composite foreign key, not by a service check, so a cross-org role uuid,
-- a scope that drifted from the catalogue, and a false officer claim are all
-- structurally impossible. Note Postgres MATCH SIMPLE skips a composite FK when
-- any referencing column is NULL, which is the wanted semantics for the two
-- nullable ones: a row claiming no officer kind and a bureau row with no pôle
-- assert nothing.
--
-- `role_in_org` IS NOT CLEARED HERE, deliberately. MemberCardService puts it on
-- the member-card scan payload and the mobile app renders it, and this migration
-- runs BEFORE the new API container (see ci.yml). Clearing it would blank the
-- role of exactly the people a BDE staffer most wants labelled at the door, on
-- installed OTA builds, with no rollback short of a database restore. The API
-- instead reads the structured role and falls back to the text. A later
-- migration can clear the matched rows once production is verified.
--
-- Reversal:
--   ALTER TABLE "ac_mandates" DROP COLUMN "roster_carried_at";
--   DROP TABLE "ac_member_roles", "ac_alumni", "ac_poles", "ac_roles";
--   ALTER TABLE "org_memberships" DROP CONSTRAINT "org_memberships_id_org_mandate_uniq";
--   DROP TYPE  "ac_role_officer_kind", "ac_role_scope";
--   Honest caveat: restoring the NON-partial org_memberships unique below will
--   FAIL once any archived duplicate has been created, so that swap is one-way
--   in practice. The real undo is the pg_dump CI takes before migrating.

DO $$ BEGIN
  CREATE TYPE "ac_role_scope" AS ENUM ('BUREAU', 'POLE');
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  CREATE TYPE "ac_role_officer_kind" AS ENUM ('PRESIDENT', 'TREASURER');
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint

-- `officer_kind` is IMMUTABLE and never editable from the UI: an org renames the
-- role ("Chef" instead of "Président") and the kind rides along, which is what
-- keeps ac_mandates' officer columns resolvable. A role carrying one also cannot
-- be deleted, because a mandate structurally needs it.
CREATE TABLE IF NOT EXISTS "ac_roles" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "deleted_at" timestamp with time zone,
  "org_id" uuid NOT NULL REFERENCES "organizations"("id") ON DELETE cascade,
  "name" text NOT NULL,
  "scope" "ac_role_scope" NOT NULL,
  "sort_order" integer DEFAULT 0 NOT NULL,
  "officer_kind" "ac_role_officer_kind",
  "in_ca" boolean DEFAULT false NOT NULL,
  -- Trivially satisfied (id is the PK); these two exist only as the targets of
  -- ac_member_roles' composite foreign keys.
  CONSTRAINT "ac_roles_id_org_scope_uniq" UNIQUE ("id", "org_id", "scope"),
  CONSTRAINT "ac_roles_id_officer_uniq" UNIQUE ("id", "officer_kind")
);
--> statement-breakpoint
-- Scope is part of the key on purpose: "Trésorier" may exist once on the bureau
-- and once as a pôle role, which some associations do use.
CREATE UNIQUE INDEX IF NOT EXISTS "ac_roles_org_scope_name_uniq"
  ON "ac_roles" ("org_id", "scope", lower("name"))
  WHERE "deleted_at" IS NULL;
--> statement-breakpoint
-- One Président role per org, or the officer sync picks a different row on every
-- write.
CREATE UNIQUE INDEX IF NOT EXISTS "ac_roles_org_officer_uniq"
  ON "ac_roles" ("org_id", "officer_kind")
  WHERE "officer_kind" IS NOT NULL AND "deleted_at" IS NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ac_roles_org_scope_idx" ON "ac_roles" ("org_id", "scope", "sort_order");
--> statement-breakpoint

-- No is_bureau flag: see the header. Pôles are org-scoped, not mandate-scoped,
-- so renaming one rewrites every historical chart and archiving one keeps it
-- visible in past charts (queries resolve pôles by id, including soft-deleted).
CREATE TABLE IF NOT EXISTS "ac_poles" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "deleted_at" timestamp with time zone,
  "org_id" uuid NOT NULL REFERENCES "organizations"("id") ON DELETE cascade,
  "name" text NOT NULL,
  "slug" text NOT NULL,
  "sort_order" integer DEFAULT 0 NOT NULL,
  CONSTRAINT "ac_poles_id_org_uniq" UNIQUE ("id", "org_id")
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "ac_poles_org_name_uniq"
  ON "ac_poles" ("org_id", lower("name"))
  WHERE "deleted_at" IS NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "ac_poles_org_slug_uniq"
  ON "ac_poles" ("org_id", "slug")
  WHERE "deleted_at" IS NULL;
--> statement-breakpoint

-- The FK target for ac_member_roles' membership/org/mandate triple. Trivially
-- satisfied; id is already the primary key.
ALTER TABLE "org_memberships"
  ADD CONSTRAINT "org_memberships_id_org_mandate_uniq" UNIQUE ("id", "org_id", "mandate_year");
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "ac_alumni" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "deleted_at" timestamp with time zone,
  "org_id" uuid NOT NULL REFERENCES "organizations"("id") ON DELETE cascade,
  "student_id" uuid NOT NULL REFERENCES "students"("id") ON DELETE cascade,
  "since" date NOT NULL,
  "last_mandate_year" text,
  "note" text,
  "recorded_by" text REFERENCES "user"("id") ON DELETE set null
);
--> statement-breakpoint
-- One row per person per org, updated in place: someone who leaves, returns and
-- leaves again must not gain a second row, or the second passation batch 409s.
CREATE UNIQUE INDEX IF NOT EXISTS "ac_alumni_org_student_uniq"
  ON "ac_alumni" ("org_id", "student_id")
  WHERE "deleted_at" IS NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ac_alumni_org_idx" ON "ac_alumni" ("org_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ac_alumni_student_idx" ON "ac_alumni" ("student_id");
--> statement-breakpoint

-- No deleted_at: an assignment is a toggle, not an entity, so unassigning is a
-- real DELETE. That avoids one tombstone per toggle (the tension org_categories
-- documents when it explains its plain-unique-plus-revive) and keeps every chart
-- join free of deleted_at predicates on this side. audit_logs still records it.
--
-- role_id is ON DELETE NO ACTION, NOT RESTRICT. Both refuse to orphan an
-- assignment, which is the point (role_id is never nullified, so BDE defect 2
-- cannot happen). But RESTRICT is checked per row and is not deferrable, and
-- OrganizationsService.permanentDelete cascades along two independent paths
-- (organizations -> ac_roles, and organizations -> org_memberships ->
-- ac_member_roles) whose relative order is unspecified, so RESTRICT would abort
-- an org delete intermittently with a raw 23503.
CREATE TABLE IF NOT EXISTS "ac_member_roles" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "membership_id" uuid NOT NULL REFERENCES "org_memberships"("id") ON DELETE cascade,
  "org_id" uuid NOT NULL REFERENCES "organizations"("id") ON DELETE cascade,
  "mandate_year" text NOT NULL,
  "role_id" uuid NOT NULL REFERENCES "ac_roles"("id") ON DELETE no action,
  "scope" "ac_role_scope" NOT NULL,
  "pole_id" uuid REFERENCES "ac_poles"("id") ON DELETE no action,
  "officer_kind" "ac_role_officer_kind",
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "created_by" text REFERENCES "user"("id") ON DELETE set null,
  -- NULLS NOT DISTINCT is load-bearing. Under the default NULLS DISTINCT the
  -- same bureau role inserts twice for the same person (both rows carrying
  -- pole_id NULL) with no violation, and the chart renders two Président chips.
  CONSTRAINT "ac_member_roles_uniq" UNIQUE NULLS NOT DISTINCT ("membership_id", "role_id", "pole_id"),
  CONSTRAINT "ac_member_roles_membership_org_mandate_fk"
    FOREIGN KEY ("membership_id", "org_id", "mandate_year")
    REFERENCES "org_memberships"("id", "org_id", "mandate_year"),
  CONSTRAINT "ac_member_roles_role_org_scope_fk"
    FOREIGN KEY ("role_id", "org_id", "scope")
    REFERENCES "ac_roles"("id", "org_id", "scope"),
  CONSTRAINT "ac_member_roles_role_officer_fk"
    FOREIGN KEY ("role_id", "officer_kind")
    REFERENCES "ac_roles"("id", "officer_kind"),
  CONSTRAINT "ac_member_roles_pole_org_fk"
    FOREIGN KEY ("pole_id", "org_id")
    REFERENCES "ac_poles"("id", "org_id"),
  -- The invariant the whole model rests on: a bureau seat has no pôle, a pôle
  -- seat has one. Precedent: ac_documents_scope_mandate_chk in 0079.
  CONSTRAINT "ac_member_roles_scope_pole_chk" CHECK (
    ("scope" = 'BUREAU' AND "pole_id" IS NULL)
    OR ("scope" = 'POLE' AND "pole_id" IS NOT NULL)
  )
);
--> statement-breakpoint
-- One président and one trésorier per mandate, at the database level.
CREATE UNIQUE INDEX IF NOT EXISTS "ac_member_roles_officer_uniq"
  ON "ac_member_roles" ("org_id", "mandate_year", "officer_kind")
  WHERE "officer_kind" IS NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ac_member_roles_org_mandate_idx" ON "ac_member_roles" ("org_id", "mandate_year");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ac_member_roles_role_idx" ON "ac_member_roles" ("role_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ac_member_roles_pole_idx" ON "ac_member_roles" ("pole_id");
--> statement-breakpoint

-- Bare and nullable, no DEFAULT. Postgres 11+ materialises a non-volatile
-- DEFAULT into every existing row, which here would fabricate a passation batch
-- for mandates that never had one. NULL is the truthful value.
ALTER TABLE "ac_mandates" ADD COLUMN IF NOT EXISTS "roster_carried_at" timestamp with time zone;
--> statement-breakpoint

-- Seed the eleven defaults for EVERY club and association, including
-- soft-deleted ones: OrganizationsService.restore un-archives orgs, and a
-- restored club whose role catalogue is empty is a silently broken page.
INSERT INTO "ac_roles" ("org_id", "name", "scope", "sort_order", "officer_kind", "in_ca")
SELECT o."id", d.name, d.scope::"ac_role_scope", d.sort_order,
       d.officer_kind::"ac_role_officer_kind", d.in_ca
FROM "organizations" o
CROSS JOIN (VALUES
  ('Président',              'BUREAU', 0, 'PRESIDENT', true),
  ('Vice Président',         'BUREAU', 1, NULL,        true),
  ('Vice Président Interne', 'BUREAU', 2, NULL,        true),
  ('VPE',                    'BUREAU', 3, NULL,        true),
  ('VPRE',                   'BUREAU', 4, NULL,        true),
  ('Trésorier',              'BUREAU', 5, 'TREASURER', true),
  ('Vice Trésorier',         'BUREAU', 6, NULL,        true),
  ('Secrétaire',             'BUREAU', 7, NULL,        true),
  ('Responsable',            'POLE',   0, NULL,        true),
  ('Vice Responsable',       'POLE',   1, NULL,        false),
  ('Membre',                 'POLE',   2, NULL,        false)
) AS d(name, scope, sort_order, officer_kind, in_ca)
WHERE o."type" IN ('CLUB', 'ASSOCIATION')
ON CONFLICT DO NOTHING;
--> statement-breakpoint

-- Backfill pass 1: the two officers, from the EXACT source.
-- ac_mandates.president_membership_id / treasurer_membership_id are facts the
-- mandate dialog has been writing alongside the free text, so they beat any text
-- match. Same lesson as the treasury dating pass: backfill from the exact
-- source, never from the inferred one. Runs first; pass 2 defers to it.
INSERT INTO "ac_member_roles" ("membership_id", "org_id", "mandate_year", "role_id", "scope", "pole_id", "officer_kind")
SELECT DISTINCT ON (mem."org_id", mem."mandate_year", r."officer_kind")
       mem."id", mem."org_id", mem."mandate_year", r."id", 'BUREAU'::"ac_role_scope", NULL, r."officer_kind"
FROM "ac_mandates" am
JOIN "org_memberships" mem
  ON mem."id" = am."president_membership_id" AND mem."org_id" = am."org_id"
JOIN "ac_roles" r
  ON r."org_id" = mem."org_id" AND r."officer_kind" = 'PRESIDENT' AND r."deleted_at" IS NULL
WHERE am."deleted_at" IS NULL
ORDER BY mem."org_id", mem."mandate_year", r."officer_kind", am."created_at" DESC
ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO "ac_member_roles" ("membership_id", "org_id", "mandate_year", "role_id", "scope", "pole_id", "officer_kind")
SELECT DISTINCT ON (mem."org_id", mem."mandate_year", r."officer_kind")
       mem."id", mem."org_id", mem."mandate_year", r."id", 'BUREAU'::"ac_role_scope", NULL, r."officer_kind"
FROM "ac_mandates" am
JOIN "org_memberships" mem
  ON mem."id" = am."treasurer_membership_id" AND mem."org_id" = am."org_id"
JOIN "ac_roles" r
  ON r."org_id" = mem."org_id" AND r."officer_kind" = 'TREASURER' AND r."deleted_at" IS NULL
WHERE am."deleted_at" IS NULL
ORDER BY mem."org_id", mem."mandate_year", r."officer_kind", am."created_at" DESC
ON CONFLICT DO NOTHING;
--> statement-breakpoint

-- Backfill pass 2: BUREAU-scope roles matched from the free text, accent- and
-- case-insensitively.
--
-- There is no `unaccent` extension in this database and there is not meant to be
-- one (common/text/name-normalize.ts says so and keeps a normalised column
-- instead), so the fold is done inline with translate(), which is character
-- based and therefore multi-byte safe. The [^a-z0-9]+ -> ' ' step is what
-- collapses "vice-président", "Vice Président" and "VICE  PRESIDENT" onto one
-- key. The identical expression is applied to both sides of the join.
--
-- POLE-scope names ("Responsable", "Membre") are DELIBERATELY not matched:
-- ac_poles is empty at this point, so such a row would either violate
-- ac_member_roles_scope_pole_chk on day one or invent a pôle per org, which is
-- exactly the fabricated history 0079's header warns against. They stay in
-- role_in_org as the free-text note, which is what was asked for.
--
-- Archived memberships are backfilled too: past mandates are the point of the
-- org chart.
INSERT INTO "ac_member_roles" ("membership_id", "org_id", "mandate_year", "role_id", "scope", "pole_id", "officer_kind")
SELECT DISTINCT ON (mem."id", r."id")
       mem."id", mem."org_id", mem."mandate_year", r."id", 'BUREAU'::"ac_role_scope", NULL, r."officer_kind"
FROM "org_memberships" mem
JOIN "organizations" o ON o."id" = mem."org_id" AND o."type" IN ('CLUB', 'ASSOCIATION')
JOIN "ac_roles" r ON r."org_id" = mem."org_id" AND r."scope" = 'BUREAU' AND r."deleted_at" IS NULL
  AND btrim(regexp_replace(lower(translate(r."name",
        'ÀÁÂÃÄÅàáâãäåÈÉÊËèéêëÌÍÎÏìíîïÒÓÔÕÖòóôõöÙÚÛÜùúûüÝýÿÇçÑñ',
        'AAAAAAaaaaaaEEEEeeeeIIIIiiiiOOOOOoooooUUUUuuuuYyyCcNn')), '[^a-z0-9]+', ' ', 'g'))
    = btrim(regexp_replace(lower(translate(mem."role_in_org",
        'ÀÁÂÃÄÅàáâãäåÈÉÊËèéêëÌÍÎÏìíîïÒÓÔÕÖòóôõöÙÚÛÜùúûüÝýÿÇçÑñ',
        'AAAAAAaaaaaaEEEEeeeeIIIIiiiiOOOOOoooooUUUUuuuuYyyCcNn')), '[^a-z0-9]+', ' ', 'g'))
WHERE mem."role_in_org" IS NOT NULL
  AND btrim(mem."role_in_org") <> ''
ORDER BY mem."id", r."id"
ON CONFLICT DO NOTHING;
--> statement-breakpoint

-- Make the roster unique PARTIAL on archived_at.
--
-- Without this the alumni feature ships with a permanent lockout: an archived
-- row keeps reserving its (student, org, mandate) slot, OrgMembershipsService
-- has no unarchive, and re-adding the person 409s forever with no path out of
-- the UI. Same lesson and same fix as migration 0054.
--
-- It is a plain unique INDEX, not a table constraint, so this is 0054's
-- DROP INDEX pattern and not 0031's ALTER TABLE ... DROP CONSTRAINT, which would
-- silently no-op here and leave the strict index in place.
--
-- Pre-condition, structural rather than checked: the index being dropped is
-- strictly stronger than its replacement, so no existing row can violate the new
-- one and the build cannot fail.
DROP INDEX IF EXISTS "org_memberships_student_org_mandate_uniq";
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "org_memberships_student_org_mandate_uniq"
  ON "org_memberships" ("student_id", "org_id", "mandate_year")
  WHERE "archived_at" IS NULL;
