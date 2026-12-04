-- V0 foundation migration
--
-- NOTE: This migration was hand-written. drizzle-kit's snapshot file
-- (drizzle/meta/0002_snapshot.json) is a copy of 0001 and does NOT reflect the
-- changes below. The next time you run `bun run db:generate`, drizzle-kit
-- will re-propose these same changes as 0003_*.sql — delete that duplicate
-- file and keep the regenerated snapshot (it'll then accurately reflect this
-- migration's effect on the schema).
--
-- Aligns the database with dashboard-spec.md V0 + Phase 1/2 schema work:
--   1. user: drop legacy `roles`, add `orgId` (Authentik service-account attribute)
--   2. organization_type: rename POLE → UMBRELLA (V0 §7.1)
--   3. organization_status: rename FROZEN → ARCHIVED (V0 §7.1)
--   4. organizations: add `slug` (unique) + `legal_info` jsonb
--   5. categories: add `category_status` enum + `status` column
--   6. permission_grants: new table for per-module access (V0 §7.7)

ALTER TABLE "user" DROP COLUMN IF EXISTS "roles";--> statement-breakpoint
ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "orgId" text;--> statement-breakpoint

ALTER TYPE "public"."organization_type" RENAME VALUE 'POLE' TO 'UMBRELLA';--> statement-breakpoint
ALTER TYPE "public"."organization_status" RENAME VALUE 'FROZEN' TO 'ARCHIVED';--> statement-breakpoint

ALTER TABLE "organizations" ADD COLUMN IF NOT EXISTS "slug" text;--> statement-breakpoint
UPDATE "organizations"
   SET "slug" = lower(regexp_replace(name, '[^a-zA-Z0-9]+', '-', 'g'))
 WHERE "slug" IS NULL;--> statement-breakpoint
ALTER TABLE "organizations" ALTER COLUMN "slug" SET NOT NULL;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'organizations_slug_unique'
  ) THEN
    ALTER TABLE "organizations" ADD CONSTRAINT "organizations_slug_unique" UNIQUE ("slug");
  END IF;
END $$;--> statement-breakpoint
ALTER TABLE "organizations" ADD COLUMN IF NOT EXISTS "legal_info" jsonb;--> statement-breakpoint

DO $$ BEGIN
  CREATE TYPE "public"."category_status" AS ENUM('ACTIVE', 'ARCHIVED');
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
ALTER TABLE "categories"
  ADD COLUMN IF NOT EXISTS "status" "public"."category_status" DEFAULT 'ACTIVE' NOT NULL;--> statement-breakpoint

DO $$ BEGIN
  CREATE TYPE "public"."grant_level" AS ENUM('read', 'write');
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "permission_grants" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "user_id" text NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  "module" text NOT NULL,
  "level" "public"."grant_level" NOT NULL,
  "granted_by" text REFERENCES "user"("id") ON DELETE SET NULL,
  "granted_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS "permission_grants_user_module_uniq"
  ON "permission_grants" ("user_id", "module");
