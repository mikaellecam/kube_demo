-- Treasury owner dimension: whose books a ledger row belongs to.
--
-- Until now there was exactly one set of books, the BDE's, and an organization
-- was reached only analytically by joining transactions.spending_entity_id ->
-- spending_entities.parent_org_id. That answers "how much of the BDE's money
-- concerns this club", which is the right question for a club, whose money the
-- BDE actually holds. It is the wrong question for an association: an
-- ASSOCIATION is legally independent with its own bank account, so the BDE
-- ledger says nothing true about what it holds.
--
-- owner_org_id says WHOSE BOOKS a row is in. It is orthogonal to
-- spending_entity_id, which stays the analytic axis (WHAT the money was for):
--
--   BDE books, club line   -> owner = UMBRELLA, entity.parent_org_id = the club
--   Asso books, own line   -> owner = the asso, entity.parent_org_id = the asso
--
-- NOT NULL and backfilled to the UMBRELLA rather than nullable-means-BDE, for
-- two reasons. One predicate shape (`= $1`) is used everywhere instead of two
-- (`IS NULL` vs `= $1`), and two shapes is where one gets forgotten. And with
-- NOT NULL and no DEFAULT, Drizzle's $inferInsert makes the column REQUIRED, so
-- tsc fails at every insert site until each one declares an owner. That
-- compiler error is the write-side checklist for the next migration's code.
--
-- Deliberately NOT added here: cash_movements, transaction_attachments and
-- budget_allocations. Each already has a NOT NULL FK to an owned parent, so a
-- second owner column could disagree with it and nothing would enforce
-- agreement. They scope through the parent instead.
--
-- Nothing reads the column yet. The scoping of every query is the next step,
-- and it must land with its inventory spec.

-- ── transactions ────────────────────────────────────────────
ALTER TABLE "transactions" ADD COLUMN IF NOT EXISTS "owner_org_id" uuid;--> statement-breakpoint

UPDATE "transactions" SET "owner_org_id" = (
  SELECT "id" FROM "organizations"
  WHERE "type" = 'UMBRELLA' AND "deleted_at" IS NULL
  ORDER BY "created_at" LIMIT 1
) WHERE "owner_org_id" IS NULL;--> statement-breakpoint

-- Fails loudly if rows exist and no UMBRELLA row does. That is the correct
-- outcome: silently leaving them unowned would put the BDE's own ledger outside
-- every future scope predicate. On a fresh empty database this passes.
ALTER TABLE "transactions" ALTER COLUMN "owner_org_id" SET NOT NULL;--> statement-breakpoint

ALTER TABLE "transactions" ADD CONSTRAINT "transactions_owner_org_id_organizations_id_fk"
  FOREIGN KEY ("owner_org_id") REFERENCES "organizations"("id") ON DELETE restrict;--> statement-breakpoint

-- (owner, date) rather than (owner): every list, summary and statement query
-- filters on the owner and then orders or ranges on the date.
CREATE INDEX IF NOT EXISTS "transactions_owner_date_idx"
  ON "transactions" ("owner_org_id", "date");--> statement-breakpoint

-- ── bank_entries ────────────────────────────────────────────
ALTER TABLE "bank_entries" ADD COLUMN IF NOT EXISTS "owner_org_id" uuid;--> statement-breakpoint

UPDATE "bank_entries" SET "owner_org_id" = (
  SELECT "id" FROM "organizations"
  WHERE "type" = 'UMBRELLA' AND "deleted_at" IS NULL
  ORDER BY "created_at" LIMIT 1
) WHERE "owner_org_id" IS NULL;--> statement-breakpoint

ALTER TABLE "bank_entries" ALTER COLUMN "owner_org_id" SET NOT NULL;--> statement-breakpoint

ALTER TABLE "bank_entries" ADD CONSTRAINT "bank_entries_owner_org_id_organizations_id_fk"
  FOREIGN KEY ("owner_org_id") REFERENCES "organizations"("id") ON DELETE restrict;--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "bank_entries_owner_date_idx"
  ON "bank_entries" ("owner_org_id", "date");--> statement-breakpoint

-- ── cash_registers ──────────────────────────────────────────
ALTER TABLE "cash_registers" ADD COLUMN IF NOT EXISTS "owner_org_id" uuid;--> statement-breakpoint

UPDATE "cash_registers" SET "owner_org_id" = (
  SELECT "id" FROM "organizations"
  WHERE "type" = 'UMBRELLA' AND "deleted_at" IS NULL
  ORDER BY "created_at" LIMIT 1
) WHERE "owner_org_id" IS NULL;--> statement-breakpoint

ALTER TABLE "cash_registers" ALTER COLUMN "owner_org_id" SET NOT NULL;--> statement-breakpoint

ALTER TABLE "cash_registers" ADD CONSTRAINT "cash_registers_owner_org_id_organizations_id_fk"
  FOREIGN KEY ("owner_org_id") REFERENCES "organizations"("id") ON DELETE restrict;--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "cash_registers_owner_idx"
  ON "cash_registers" ("owner_org_id");--> statement-breakpoint

-- ── bank_account_config: singleton becomes one row per owner ─
-- The single-row rule was enforced only in the application (get() took the
-- lowest id), so two concurrent first-time upserts could have left a second row
-- behind. Drop any duplicate before the unique index, keeping the oldest, which
-- is the row get() has been returning all along.
ALTER TABLE "bank_account_config" ADD COLUMN IF NOT EXISTS "owner_org_id" uuid;--> statement-breakpoint

UPDATE "bank_account_config" SET "owner_org_id" = (
  SELECT "id" FROM "organizations"
  WHERE "type" = 'UMBRELLA' AND "deleted_at" IS NULL
  ORDER BY "created_at" LIMIT 1
) WHERE "owner_org_id" IS NULL;--> statement-breakpoint

DELETE FROM "bank_account_config" a
  USING "bank_account_config" b
  WHERE a."owner_org_id" = b."owner_org_id"
    AND a."id" > b."id";--> statement-breakpoint

ALTER TABLE "bank_account_config" ALTER COLUMN "owner_org_id" SET NOT NULL;--> statement-breakpoint

ALTER TABLE "bank_account_config" ADD CONSTRAINT "bank_account_config_owner_org_id_organizations_id_fk"
  FOREIGN KEY ("owner_org_id") REFERENCES "organizations"("id") ON DELETE restrict;--> statement-breakpoint

-- Replaces the application-level singleton rule with a database one, and gives
-- the service an ON CONFLICT target so the naked UPDATE (no WHERE) can go away.
CREATE UNIQUE INDEX IF NOT EXISTS "bank_account_config_owner_uniq"
  ON "bank_account_config" ("owner_org_id");
