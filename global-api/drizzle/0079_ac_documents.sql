-- A&C Documents module (modules/documents) and the Association Charter.
--
-- Two things at once. The Documents module is an optional, unpoliced filing
-- cabinet for A&C organizations: categories, assemblées (AGO/AGE/AGM), versioned
-- files, and mandate-scoped archival so an incoming bureau can follow a document
-- through the terms. The BDE validates nothing here.
--
-- The Association Charter is the one mandatory thing in that cabinet, and only
-- for organizations of type ASSOCIATION. The BDE publishes a blank template, the
-- association uploads a scan signed on paper by its president, a BDE member
-- validates it, and it is valid 365 sliding days. An association whose charter
-- has lapsed for more than 30 days keeps every read and loses every write, via
-- CharterWriteBlockGuard.
--
-- NOTHING IS DENORMALISED. There is deliberately no charter_status, no
-- charter_valid_until and no charter_due_at column on `organizations`: every
-- status is derived at read time by computeCharterStatus() from the rows below,
-- so the guard, the A&C banner, the BDE board and the reminder sweep can never
-- disagree, and a wrong resign-by date is undone by editing one row instead of
-- reversing a bulk UPDATE.
--
-- Greenfield; NO BACKFILL, and none is possible to get wrong. While no template
-- row carries a `published_at`, computeCharterStatus returns NOT_APPLICABLE for
-- every association, so the write block cannot fire before the BDE has published
-- something to sign. That is also why this migration adds no column to an
-- existing table and therefore never meets the Postgres 11+ ADD COLUMN DEFAULT
-- trap (which writes the default into every existing row and fabricates
-- history). That trap returns the moment somebody decides to cache a status.
--
-- Reversal:
--   DROP TABLE "ac_charter_reminders", "ac_charter_extensions", "ac_charters",
--              "ac_charter_templates", "ac_document_assemblies",
--              "ac_document_versions", "ac_documents", "ac_assemblies",
--              "ac_document_categories", "ac_mandates";
--   DROP TYPE  "ac_charter_reminder_kind", "ac_charter_status",
--              "ac_document_scope", "ac_assembly_kind";
--   (the notification_type / notification_audience values stay; removing an enum
--    value needs the create-new-type / ALTER COLUMN USING / DROP / RENAME dance,
--    see 0021, and an unused value is harmless.)

DO $$ BEGIN
  CREATE TYPE "ac_assembly_kind" AS ENUM ('AGO', 'AGE', 'AGM', 'AUTRE');
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  CREATE TYPE "ac_document_scope" AS ENUM ('MANDATE', 'PERMANENT');
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  CREATE TYPE "ac_charter_status" AS ENUM ('PENDING', 'ACTIVE', 'REJECTED', 'SUPERSEDED');
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  CREATE TYPE "ac_charter_reminder_kind" AS ENUM ('T_MINUS_30', 'T_MINUS_7', 'EXPIRED', 'BLOCKED', 'MANUAL');
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
-- A term of office. Lives in the shared organizations domain, not in Documents:
-- the announced A&C rehaul (events timeline, org treasury, member space) will
-- all bucket by mandate. `passation_recorded_at` is stamped by the service on
-- the NULL-to-set transition of `passation_date` and never accepted from a DTO,
-- because anchoring the charter re-sign grace on a user-supplied date lets a
-- handover entered six months late block the org the instant it is saved.
CREATE TABLE IF NOT EXISTS "ac_mandates" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "deleted_at" timestamp with time zone,
  "org_id" uuid NOT NULL REFERENCES "organizations"("id") ON DELETE cascade,
  "mandate_year" text NOT NULL,
  "passation_date" date,
  "passation_recorded_at" timestamp with time zone,
  "president_membership_id" uuid REFERENCES "org_memberships"("id") ON DELETE set null,
  "president_name" text,
  "recorded_by" text REFERENCES "user"("id") ON DELETE set null,
  "notes" text
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ac_document_categories" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "deleted_at" timestamp with time zone,
  "name" text NOT NULL,
  "slug" text NOT NULL,
  "description" text,
  "sort_order" integer DEFAULT 0 NOT NULL,
  "is_system" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ac_assemblies" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "deleted_at" timestamp with time zone,
  "org_id" uuid NOT NULL REFERENCES "organizations"("id") ON DELETE cascade,
  "mandate_id" uuid REFERENCES "ac_mandates"("id") ON DELETE set null,
  "kind" "ac_assembly_kind" NOT NULL,
  "held_on" date NOT NULL,
  "title" text,
  "notes" text
);
--> statement-breakpoint
-- `scope` is the ARCHIVAL axis only: a MANDATE document is archived once its
-- mandate's passation_date has passed (derived, there is no archived_at column
-- and no job that sets one). Which assemblée a document was presented at is a
-- separate many-to-many question answered by ac_document_assemblies.
CREATE TABLE IF NOT EXISTS "ac_documents" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "deleted_at" timestamp with time zone,
  "org_id" uuid NOT NULL REFERENCES "organizations"("id") ON DELETE cascade,
  "category_id" uuid NOT NULL REFERENCES "ac_document_categories"("id") ON DELETE restrict,
  "custom_category" text,
  "title" text NOT NULL,
  "description" text,
  "scope" "ac_document_scope" NOT NULL,
  "mandate_id" uuid REFERENCES "ac_mandates"("id") ON DELETE set null,
  "copied_from_id" uuid REFERENCES "ac_documents"("id") ON DELETE set null,
  "system_locked" boolean DEFAULT false NOT NULL,
  CONSTRAINT "ac_documents_scope_mandate_chk" CHECK (
    ("scope" = 'MANDATE' AND "mandate_id" IS NOT NULL)
    OR ("scope" = 'PERMANENT' AND "mandate_id" IS NULL)
  )
);
--> statement-breakpoint
-- No deleted_at: a version is an immutable fact about a file that was uploaded,
-- not an entity with a lifecycle. Retiring a document soft-deletes the parent.
-- The current version is max(version), derived rather than denormalised onto the
-- parent, which also keeps the two tables from being mutually referential.
CREATE TABLE IF NOT EXISTS "ac_document_versions" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "document_id" uuid NOT NULL REFERENCES "ac_documents"("id") ON DELETE cascade,
  "version" integer NOT NULL,
  "filename" text NOT NULL,
  "mime_type" text NOT NULL,
  "file_path" text NOT NULL,
  "file_size" integer NOT NULL,
  "note" text,
  "uploaded_by" text NOT NULL,
  "uploaded_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ac_document_assemblies" (
  "document_id" uuid NOT NULL REFERENCES "ac_documents"("id") ON DELETE cascade,
  "assembly_id" uuid NOT NULL REFERENCES "ac_assemblies"("id") ON DELETE cascade,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "ac_document_assemblies_pk" PRIMARY KEY ("document_id", "assembly_id")
);
--> statement-breakpoint
-- A row with a NULL published_at is a draft and is inert. That is what makes
-- this whole migration safe with no backfill.
CREATE TABLE IF NOT EXISTS "ac_charter_templates" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "deleted_at" timestamp with time zone,
  "version" integer NOT NULL,
  "label" text NOT NULL,
  "file_path" text NOT NULL,
  "filename" text NOT NULL,
  "mime_type" text NOT NULL,
  "file_size" integer NOT NULL,
  "published_at" timestamp with time zone,
  "resign_by" date,
  "superseded_at" timestamp with time zone,
  "published_by" text,
  "notes" text
);
--> statement-breakpoint
-- org_id is RESTRICT, not cascade, unlike every other org-scoped table here: a
-- BDI hard-deleting an archived org must not silently erase a retained legal
-- record. OrganizationsService.permanentDelete carries the matching count check
-- so this surfaces as a French 400 rather than a raw foreign-key violation.
CREATE TABLE IF NOT EXISTS "ac_charters" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "deleted_at" timestamp with time zone,
  "org_id" uuid NOT NULL REFERENCES "organizations"("id") ON DELETE restrict,
  "template_id" uuid NOT NULL REFERENCES "ac_charter_templates"("id") ON DELETE restrict,
  "document_id" uuid NOT NULL REFERENCES "ac_documents"("id") ON DELETE restrict,
  "status" "ac_charter_status" DEFAULT 'PENDING' NOT NULL,
  "signed_president_name" text NOT NULL,
  "signed_on" date,
  "mandate_id" uuid REFERENCES "ac_mandates"("id") ON DELETE set null,
  "uploaded_by" text NOT NULL,
  "uploaded_at" timestamp with time zone DEFAULT now() NOT NULL,
  "validated_by" text,
  "validated_at" timestamp with time zone,
  "valid_until" date,
  "forced_renewal" boolean DEFAULT false NOT NULL,
  "rejection_reason" text,
  "superseded_by" uuid REFERENCES "ac_charters"("id") ON DELETE set null
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ac_charter_extensions" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "deleted_at" timestamp with time zone,
  "org_id" uuid NOT NULL REFERENCES "organizations"("id") ON DELETE cascade,
  "extended_until" date NOT NULL,
  "reason" text NOT NULL,
  "granted_by" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ac_charter_reminders" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "deleted_at" timestamp with time zone,
  "org_id" uuid NOT NULL REFERENCES "organizations"("id") ON DELETE cascade,
  "charter_id" uuid REFERENCES "ac_charters"("id") ON DELETE set null,
  "kind" "ac_charter_reminder_kind" NOT NULL,
  "deadline_on" date NOT NULL,
  "sent_to" text NOT NULL,
  "channel" text NOT NULL,
  "sent_by" text,
  "sent_at" timestamp with time zone DEFAULT now() NOT NULL,
  "error" text
);
--> statement-breakpoint
-- Partial, not plain: archiving a mandate must free its year, or re-creating one
-- after a mistaken delete hits a unique violation with no way out (migration
-- 0054, the student archive lockout, is the same lesson).
CREATE UNIQUE INDEX IF NOT EXISTS "ac_mandates_org_year_uniq"
  ON "ac_mandates" ("org_id", "mandate_year") WHERE "deleted_at" IS NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ac_mandates_org_passation_idx"
  ON "ac_mandates" ("org_id", "passation_recorded_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ac_mandates_org_year_idx"
  ON "ac_mandates" ("org_id", "mandate_year");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "ac_document_categories_slug_uniq"
  ON "ac_document_categories" ("slug");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "ac_document_categories_name_uniq"
  ON "ac_document_categories" ("name") WHERE "deleted_at" IS NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ac_document_categories_sort_idx"
  ON "ac_document_categories" ("sort_order");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ac_assemblies_org_held_idx"
  ON "ac_assemblies" ("org_id", "held_on");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ac_assemblies_mandate_idx"
  ON "ac_assemblies" ("mandate_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ac_documents_org_idx"
  ON "ac_documents" ("org_id", "deleted_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ac_documents_org_mandate_idx"
  ON "ac_documents" ("org_id", "mandate_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ac_documents_org_category_idx"
  ON "ac_documents" ("org_id", "category_id");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "ac_document_versions_document_version_uniq"
  ON "ac_document_versions" ("document_id", "version");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ac_document_versions_document_idx"
  ON "ac_document_versions" ("document_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ac_document_assemblies_assembly_idx"
  ON "ac_document_assemblies" ("assembly_id");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "ac_charter_templates_version_uniq"
  ON "ac_charter_templates" ("version") WHERE "deleted_at" IS NULL;
--> statement-breakpoint
-- One-row partial unique, indexed on a constant so the predicate does the work:
-- at most one template is ever in force. The charter status query LEFT JOINs
-- this table unconditioned on org, so a second published row would fan the join
-- out and silently double every association's status.
CREATE UNIQUE INDEX IF NOT EXISTS "ac_charter_templates_current_uniq"
  ON "ac_charter_templates" ((1))
  WHERE "published_at" IS NOT NULL AND "superseded_at" IS NULL AND "deleted_at" IS NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ac_charter_templates_published_idx"
  ON "ac_charter_templates" ("published_at");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "ac_charters_one_pending_uniq"
  ON "ac_charters" ("org_id") WHERE "status" = 'PENDING' AND "deleted_at" IS NULL;
--> statement-breakpoint
-- Two BDE members validating two different pending charters at the same moment
-- would otherwise leave two ACTIVE rows with different valid_until values and no
-- defined answer for which one the write block reads.
CREATE UNIQUE INDEX IF NOT EXISTS "ac_charters_one_active_uniq"
  ON "ac_charters" ("org_id") WHERE "status" = 'ACTIVE' AND "deleted_at" IS NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ac_charters_org_status_idx"
  ON "ac_charters" ("org_id", "status");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ac_charters_deadline_idx"
  ON "ac_charters" ("valid_until") WHERE "status" = 'ACTIVE' AND "deleted_at" IS NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ac_charter_extensions_org_idx"
  ON "ac_charter_extensions" ("org_id", "extended_until");
--> statement-breakpoint
-- The idempotency key for the daily reminder sweep: it is what lets the sweep be
-- a plain host timer with no leader election, and makes double-clicking
-- "Relancer" a no-op. deadline_on is part of the key so a renewed charter's NEW
-- deadline legitimately earns a fresh T-30; rows carrying an error are excluded
-- so a send that threw stays retryable.
CREATE UNIQUE INDEX IF NOT EXISTS "ac_charter_reminders_once_uniq"
  ON "ac_charter_reminders" ("org_id", "kind", "deadline_on")
  WHERE "deleted_at" IS NULL AND "error" IS NULL AND "kind" <> 'MANUAL';
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ac_charter_reminders_org_idx"
  ON "ac_charter_reminders" ("org_id", "sent_at");
--> statement-breakpoint
-- The offered vocabulary, not an imposed one. "charte" and "autre" are the two
-- slugs application code branches on and carry is_system so they cannot be
-- deleted. Uses no enum value added below, which is what keeps this INSERT legal
-- in the same transaction as the ALTER TYPEs.
INSERT INTO "ac_document_categories" ("name", "slug", "description", "sort_order", "is_system")
VALUES
  ('Bilan humain', 'bilan-humain', 'Bilan de mandat, effectifs et vie associative', 10, false),
  ('Bilan financier', 'bilan-financier', 'Comptes annuels et bilan de trésorerie', 20, false),
  ('Statuts', 'statuts', 'Statuts de l''association et leurs modifications', 30, false),
  ('Règlement intérieur', 'reglement-interieur', 'Règlement intérieur en vigueur', 40, false),
  ('Procès verbal d''assemblée', 'pv-assemblee', 'Comptes rendus d''AGO, d''AGE et d''AGM', 50, false),
  ('Récépissé de préfecture', 'recepisse-prefecture', 'Déclarations et récépissés de préfecture', 60, false),
  ('Attestation d''assurance', 'attestation-assurance', 'Attestations d''assurance en cours de validité', 70, false),
  ('Charte', 'charte', 'Charte des associations signée par le président', 80, true),
  ('Autre', 'autre', 'Tout document ne relevant pas des catégories ci-dessus', 90, true)
ON CONFLICT ("slug") DO NOTHING;
--> statement-breakpoint
-- New enum values only; nothing in this migration inserts them, which is what
-- keeps ALTER TYPE ... ADD VALUE legal inside drizzle's migration transaction.
-- Note the transaction wraps the whole PENDING BATCH, not just this file: never
-- seed a row using one of these values until a later release.
ALTER TYPE "notification_type" ADD VALUE IF NOT EXISTS 'CHARTER_SUBMITTED';
--> statement-breakpoint
ALTER TYPE "notification_type" ADD VALUE IF NOT EXISTS 'CHARTER_VALIDATED';
--> statement-breakpoint
ALTER TYPE "notification_type" ADD VALUE IF NOT EXISTS 'CHARTER_REJECTED';
--> statement-breakpoint
ALTER TYPE "notification_type" ADD VALUE IF NOT EXISTS 'CHARTER_RESIGN_REQUIRED';
--> statement-breakpoint
ALTER TYPE "notification_type" ADD VALUE IF NOT EXISTS 'CHARTER_EXPIRING';
--> statement-breakpoint
ALTER TYPE "notification_type" ADD VALUE IF NOT EXISTS 'CHARTER_EXPIRED';
--> statement-breakpoint
ALTER TYPE "notification_type" ADD VALUE IF NOT EXISTS 'CHARTER_BLOCKED';
--> statement-breakpoint
ALTER TYPE "notification_audience" ADD VALUE IF NOT EXISTS 'CHARTER_VALIDATORS';
