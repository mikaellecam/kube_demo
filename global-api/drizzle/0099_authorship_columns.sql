-- "Who last touched this line", on the four money tables.
--
-- Each table started from a different place: `transactions` and `cash_movements`
-- already had `created_by`, `cotisants` calls it `recorded_by` and points it at
-- `user.id`, and `bank_entries` had no authorship at all. None of the four had an
-- updated_by.
--
-- Derived from `audit_logs` rather than read from it at query time, and that is
-- a deliberate trade: `audit_logs` carries NO INDEXES, so a lateral "latest write
-- for this row" on every list would sequential-scan the whole table per page.
-- One backfill here, a column read afterwards.
--
-- Rows with no audit record keep NULL and render as a dash. Never claim an
-- author we cannot prove, the same rule migration 0070 set for treasury dates.

ALTER TABLE "transactions" ADD COLUMN IF NOT EXISTS "updated_by" text;--> statement-breakpoint
ALTER TABLE "cash_movements" ADD COLUMN IF NOT EXISTS "updated_by" text;--> statement-breakpoint
ALTER TABLE "cotisants" ADD COLUMN IF NOT EXISTS "updated_by" text;--> statement-breakpoint
ALTER TABLE "bank_entries" ADD COLUMN IF NOT EXISTS "created_by" text;--> statement-breakpoint
ALTER TABLE "bank_entries" ADD COLUMN IF NOT EXISTS "updated_by" text;--> statement-breakpoint

-- Added BARE, with no DEFAULT. `ADD COLUMN ... DEFAULT now()` would stamp every
-- existing cotisant with today's date, which is a false claim that reads exactly
-- like a true one. The default is attached below, after the backfill, so it
-- applies to new rows only.
ALTER TABLE "cotisants" ADD COLUMN IF NOT EXISTS "updated_at" timestamp with time zone;--> statement-breakpoint

-- Latest recorded write per row. DISTINCT ON needs the ORDER BY to lead with the
-- same expression it distinguishes on, hence (entity_id, timestamp DESC).
UPDATE "transactions" t SET "updated_by" = a."user_id"
FROM (
  SELECT DISTINCT ON ("entity_id") "entity_id", "user_id"
  FROM "audit_logs" WHERE "entity_type" = 'transaction' AND "action" = 'UPDATE'
  ORDER BY "entity_id", "timestamp" DESC
) a
WHERE a."entity_id" = t."id" AND t."updated_by" IS NULL;--> statement-breakpoint

UPDATE "cash_movements" m SET "updated_by" = a."user_id"
FROM (
  SELECT DISTINCT ON ("entity_id") "entity_id", "user_id"
  FROM "audit_logs" WHERE "entity_type" = 'cash_movement' AND "action" = 'UPDATE'
  ORDER BY "entity_id", "timestamp" DESC
) a
WHERE a."entity_id" = m."id" AND m."updated_by" IS NULL;--> statement-breakpoint

UPDATE "cotisants" c SET "updated_by" = a."user_id", "updated_at" = a."timestamp"
FROM (
  SELECT DISTINCT ON ("entity_id") "entity_id", "user_id", "timestamp"
  FROM "audit_logs" WHERE "entity_type" = 'cotisant' AND "action" = 'UPDATE'
  ORDER BY "entity_id", "timestamp" DESC
) a
WHERE a."entity_id" = c."id" AND c."updated_by" IS NULL;--> statement-breakpoint

UPDATE "bank_entries" b SET "updated_by" = a."user_id"
FROM (
  SELECT DISTINCT ON ("entity_id") "entity_id", "user_id"
  FROM "audit_logs" WHERE "entity_type" = 'bank_entry' AND "action" = 'UPDATE'
  ORDER BY "entity_id", "timestamp" DESC
) a
WHERE a."entity_id" = b."id" AND b."updated_by" IS NULL;--> statement-breakpoint

-- `bank_entries` never had a creator at all, so its CREATE records are the only
-- source there is.
UPDATE "bank_entries" b SET "created_by" = a."user_id"
FROM (
  SELECT DISTINCT ON ("entity_id") "entity_id", "user_id"
  FROM "audit_logs" WHERE "entity_type" = 'bank_entry' AND "action" = 'CREATE'
  ORDER BY "entity_id", "timestamp" DESC
) a
WHERE a."entity_id" = b."id" AND b."created_by" IS NULL;--> statement-breakpoint

ALTER TABLE "cotisants" ALTER COLUMN "updated_at" SET DEFAULT now();
