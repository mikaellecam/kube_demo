-- A&C treasury requests (modules/treasury/requests) — the write half of the A&C
-- treasury space. An association or club either declares money it has received
-- (INCOME_DECLARATION) or asks permission to spend (SPEND_REQUEST); the BDE
-- treasurer approves or rejects from one queue.
--
-- On approval the two kinds diverge:
--   * INCOME_DECLARATION → an INCOME transaction is created by the
--     `treasury.request.approved` listener (source_type = 'TREASURY_REQUEST'),
--     linked back through `transaction_id`.
--   * SPEND_REQUEST      → nothing is written to the ledger; the amount counts
--     as a commitment against the org's subvention until the spend really lands
--     (as an NDF or a BDE-entered transaction).
--
-- Also extends the notification enums so the treasurer gets a queue feed and the
-- requesting org gets its outcome.

DO $$ BEGIN
  CREATE TYPE "treasury_request_kind" AS ENUM ('INCOME_DECLARATION', 'SPEND_REQUEST');
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  CREATE TYPE "treasury_request_status" AS ENUM ('SUBMITTED', 'APPROVED', 'REJECTED', 'CANCELLED');
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "treasury_requests" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "deleted_at" timestamp with time zone,
  "kind" "treasury_request_kind" NOT NULL,
  "status" "treasury_request_status" DEFAULT 'SUBMITTED' NOT NULL,
  "org_id" uuid NOT NULL REFERENCES "organizations"("id") ON DELETE restrict,
  "spending_entity_id" uuid REFERENCES "spending_entities"("id") ON DELETE set null,
  "label" text NOT NULL,
  "description" text,
  "amount" numeric(10, 2) NOT NULL,
  "occurred_on" date NOT NULL,
  "payment_method" "payment_method",
  "submitted_by" text NOT NULL,
  "reviewed_by" text,
  "reviewed_at" timestamp with time zone,
  "rejection_reason" text,
  "transaction_id" uuid REFERENCES "transactions"("id") ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "treasury_requests_org_status_idx"
  ON "treasury_requests" ("org_id", "status", "deleted_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "treasury_requests_status_idx"
  ON "treasury_requests" ("status", "created_at");
--> statement-breakpoint
-- New enum values only; nothing in this migration inserts them, which is what
-- keeps ALTER TYPE ... ADD VALUE legal inside drizzle's migration transaction.
ALTER TYPE "notification_type" ADD VALUE IF NOT EXISTS 'TREASURY_REQUEST_SUBMITTED';
--> statement-breakpoint
ALTER TYPE "notification_type" ADD VALUE IF NOT EXISTS 'TREASURY_REQUEST_APPROVED';
--> statement-breakpoint
ALTER TYPE "notification_type" ADD VALUE IF NOT EXISTS 'TREASURY_REQUEST_REJECTED';
--> statement-breakpoint
ALTER TYPE "notification_audience" ADD VALUE IF NOT EXISTS 'TREASURY_VALIDATORS';
