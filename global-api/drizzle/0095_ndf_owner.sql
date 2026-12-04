-- Notes de frais, forked by whose books reimburse them.
--
-- Until now every NDF was paid out of the BDE's account, so the expense it
-- creates on approval always landed on the BDE's ledger and the numbering could
-- be one global sequence. An association reimbursing its own member is the same
-- document with a different payer, and two things follow.
--
-- 1. NUMBERING BECOMES PER-OWNER. `nextNumber` is `SELECT ... ORDER BY number
--    DESC LIMIT 1` then increment: a read-then-insert with no lock, which has
--    only ever been safe because one treasurer approves one NDF at a time. A
--    second approving population makes that race real. A shared sequence would
--    also punch holes in each org's numbering, and an association's accountant
--    expects ODR-0001..n for THAT legal entity, not every fourth number.
--
--    So the unique constraint moves from `number` to (owner_org_id, number) and
--    the service scopes the lookup and retries once on 23505.
--
-- 2. HISTORY IS NOT RENUMBERED. Everything existing is backfilled to the
--    UMBRELLA, which keeps every number that has been printed on a PDF, quoted
--    in an email or filed in an accounting binder exactly as it is. Renumbering
--    would be a cheap-looking change that invalidates paper.

-- ── expense_reports ─────────────────────────────────────────
ALTER TABLE "expense_reports" ADD COLUMN IF NOT EXISTS "owner_org_id" uuid;--> statement-breakpoint

-- Not `submitted_for_org_id`: that is WHO THE COST IS CHARGED TO, which for a
-- club is the club even though the BDE pays. The owner is who pays, and before
-- this migration that was always the BDE.
UPDATE "expense_reports" SET "owner_org_id" = (
  SELECT "id" FROM "organizations"
  WHERE "type" = 'UMBRELLA' AND "deleted_at" IS NULL
  ORDER BY "created_at" LIMIT 1
) WHERE "owner_org_id" IS NULL;--> statement-breakpoint

ALTER TABLE "expense_reports" ALTER COLUMN "owner_org_id" SET NOT NULL;--> statement-breakpoint

ALTER TABLE "expense_reports" ADD CONSTRAINT "expense_reports_owner_org_id_organizations_id_fk"
  FOREIGN KEY ("owner_org_id") REFERENCES "organizations"("id") ON DELETE restrict;--> statement-breakpoint

-- Drizzle named the original `.unique()` after the column.
ALTER TABLE "expense_reports"
  DROP CONSTRAINT IF EXISTS "expense_reports_number_unique";--> statement-breakpoint

ALTER TABLE "expense_reports"
  ADD CONSTRAINT "expense_reports_owner_number_uniq" UNIQUE ("owner_org_id", "number");--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "expense_reports_owner_idx"
  ON "expense_reports" ("owner_org_id");--> statement-breakpoint

-- ── reimbursement_orders ────────────────────────────────────
ALTER TABLE "reimbursement_orders" ADD COLUMN IF NOT EXISTS "owner_org_id" uuid;--> statement-breakpoint

-- Taken from the parent NDF rather than resolved again, so the two can never
-- disagree about who reimbursed what.
UPDATE "reimbursement_orders" o
  SET "owner_org_id" = e."owner_org_id"
  FROM "expense_reports" e
  WHERE e."id" = o."expense_report_id" AND o."owner_org_id" IS NULL;--> statement-breakpoint

ALTER TABLE "reimbursement_orders" ALTER COLUMN "owner_org_id" SET NOT NULL;--> statement-breakpoint

ALTER TABLE "reimbursement_orders" ADD CONSTRAINT "reimbursement_orders_owner_org_id_organizations_id_fk"
  FOREIGN KEY ("owner_org_id") REFERENCES "organizations"("id") ON DELETE restrict;--> statement-breakpoint

ALTER TABLE "reimbursement_orders"
  DROP CONSTRAINT IF EXISTS "reimbursement_orders_number_unique";--> statement-breakpoint

ALTER TABLE "reimbursement_orders"
  ADD CONSTRAINT "reimbursement_orders_owner_number_uniq" UNIQUE ("owner_org_id", "number");
