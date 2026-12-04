-- Two treasury tables carried no date at all, so two treasury acts had no
-- record of when they happened outside the audit log:
--   * matching a bank entry to a transaction (`reconciliations`)
--   * editing the account's opening balance (`bank_account_config`)
--
-- Both columns are NULLABLE with a `now()` default. New rows always get a real
-- value; historical rows are backfilled below only where the date can be
-- PROVEN, and otherwise stay NULL and render as an empty dash.
--
-- Deliberately NOT `NOT NULL DEFAULT now()`: that would stamp every historical
-- reconciliation with the migration date, writing a false claim into a treasury
-- audit trail that is indistinguishable from a true one.

-- Added WITHOUT a default on purpose. Postgres 11+ evaluates a non-volatile
-- DEFAULT once at ADD COLUMN time and stores it as the value of every existing
-- row, so `ADD COLUMN ... DEFAULT now()` would stamp the migration timestamp on
-- every historical reconciliation. That is precisely the false claim this
-- migration exists to avoid. The default is attached at the bottom instead,
-- once the backfill has run, so it only ever applies to future inserts.
ALTER TABLE "reconciliations" ADD COLUMN IF NOT EXISTS "reconciled_at" timestamp with time zone;

ALTER TABLE "bank_account_config" ADD COLUMN IF NOT EXISTS "created_at" timestamp with time zone;
ALTER TABLE "bank_account_config" ADD COLUMN IF NOT EXISTS "updated_at" timestamp with time zone;

-- Backfill from the audit log rather than by inference.
--
-- `POST /api/treasury/bank-entries/reconciliations` is decorated
-- `@Audit({ entityType: "reconciliation" })` and is not a `singleton`, so
-- `resolveEntityId` records the reconciliation's own UUID in `audit_logs.entity_id`.
-- The join below is therefore exact, not a guess. Rows created before auditing
-- covered this route (or seeded directly) match nothing and stay NULL.
--
-- Copying `bank_entries.created_at` was rejected: a reconciliation is a strictly
-- later act than the entry's import, so that produces a plausible wrong answer,
-- and a dash is more honest than a plausible wrong answer.
UPDATE "reconciliations" r
SET "reconciled_at" = a.first_seen
FROM (
  SELECT "entity_id", MIN("timestamp") AS first_seen
  FROM "audit_logs"
  WHERE "entity_type" = 'reconciliation' AND "action" = 'CREATE'
  GROUP BY "entity_id"
) a
WHERE a."entity_id" = r."id";

-- Same source for the singleton config row. `opening_date` is deliberately not
-- used as a fallback: it is the business date of the opening balance, not the
-- date somebody typed it in.
UPDATE "bank_account_config" c
SET "created_at" = a.first_seen,
    "updated_at" = a.last_seen
FROM (
  SELECT "entity_id", MIN("timestamp") AS first_seen, MAX("timestamp") AS last_seen
  FROM "audit_logs"
  WHERE "entity_type" = 'bank_account_config'
  GROUP BY "entity_id"
) a
WHERE a."entity_id" = c."id";

-- Future rows only: every existing row has now been either backfilled from a
-- proven audit record or deliberately left NULL.
ALTER TABLE "reconciliations" ALTER COLUMN "reconciled_at" SET DEFAULT now();
ALTER TABLE "bank_account_config" ALTER COLUMN "created_at" SET DEFAULT now();
ALTER TABLE "bank_account_config" ALTER COLUMN "updated_at" SET DEFAULT now();
