-- Spending entities — the V1 reporting axis for the Bilan and mandate report.
--
-- A spending entity is a "line a transaction can be charged to": an org as a
-- whole (ORG_LINE), an event owned by an org (EVENT), or an ad-hoc line that
-- doesn't fit either (AD_HOC). Every entity rolls up to a real organization
-- via parent_org_id.
--
-- Backfill: every existing organization gets a matching ORG_LINE entity. Every
-- non-bureau BDE pôle also gets an ORG_LINE entity parented to UMBRELLA. The
-- backfill is idempotent (ON CONFLICT DO NOTHING on the unique index).

-- ── Kind enum ───────────────────────────────────────────────
DO $$ BEGIN
  CREATE TYPE "public"."spending_entity_kind" AS ENUM ('ORG_LINE', 'EVENT', 'AD_HOC');
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint

-- ── Table ───────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS "spending_entities" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "deleted_at" timestamp with time zone,
  "name" text NOT NULL,
  "kind" "public"."spending_entity_kind" NOT NULL,
  "parent_org_id" uuid NOT NULL REFERENCES "organizations"("id") ON DELETE RESTRICT
);--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS "spending_entities_parent_name_uniq"
  ON "spending_entities" ("parent_org_id", "name")
  WHERE "deleted_at" IS NULL;--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "spending_entities_parent_idx"
  ON "spending_entities" ("parent_org_id");--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "spending_entities_kind_idx"
  ON "spending_entities" ("kind");--> statement-breakpoint

-- ── Backfill: one ORG_LINE per existing organization ────────
INSERT INTO "spending_entities" ("name", "kind", "parent_org_id")
SELECT o."name", 'ORG_LINE', o."id"
FROM "organizations" o
WHERE o."deleted_at" IS NULL
ON CONFLICT DO NOTHING;--> statement-breakpoint

-- ── Backfill: one ORG_LINE per non-bureau BDE pôle ──────────
-- Pôles are parented to the UMBRELLA so the Bilan can show "Pôle X" as a
-- spend line under the BDE. Bureau pôles (the BDE board itself) get no
-- entity — their spend is the BDE's own.
INSERT INTO "spending_entities" ("name", "kind", "parent_org_id")
SELECT 'Pôle ' || p."name", 'ORG_LINE', u."id"
FROM "bde_poles" p
CROSS JOIN LATERAL (
  SELECT "id" FROM "organizations"
  WHERE "type" = 'UMBRELLA' AND "deleted_at" IS NULL
  LIMIT 1
) u
WHERE p."deleted_at" IS NULL
  AND p."is_bureau" = false
ON CONFLICT DO NOTHING;
