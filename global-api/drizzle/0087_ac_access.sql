-- A&C per-person dashboard access (modules/ac-access).
--
-- Replaces the shared `a&c-account` login per org. A person listed in
-- `ac_access` picks the org on the dashboard; the choice lives on their SESSION
-- row (`actingOrgId`), next to `impersonatedUserId`, so the mobile app's session
-- is never affected. SessionGuard then resolves them as AC_ACCOUNT + that org.
--
-- Both uniques are PARTIAL on purpose: a revoked access or a used/revoked invite
-- must not reserve its slot (the migration 0054 lockout lesson).

DO $$ BEGIN
  CREATE TYPE "ac_access_granted_via" AS ENUM ('INVITE', 'ORG', 'BDE');
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ac_access" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"student_id" uuid NOT NULL,
	"granted_via" "ac_access_granted_via" NOT NULL,
	"granted_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"revoked_at" timestamp with time zone,
	"revoked_by" text
);--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "ac_access" ADD CONSTRAINT "ac_access_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "ac_access" ADD CONSTRAINT "ac_access_student_id_students_id_fk" FOREIGN KEY ("student_id") REFERENCES "public"."students"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "ac_access" ADD CONSTRAINT "ac_access_granted_by_user_id_fk" FOREIGN KEY ("granted_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "ac_access" ADD CONSTRAINT "ac_access_revoked_by_user_id_fk" FOREIGN KEY ("revoked_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "ac_access_org_student_live_uniq" ON "ac_access" USING btree ("org_id","student_id") WHERE "revoked_at" IS NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ac_access_student_live_idx" ON "ac_access" USING btree ("student_id") WHERE "revoked_at" IS NULL;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ac_access_invites" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"token_hash" text NOT NULL,
	"sent_to" text,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone,
	"used_by" text,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "ac_access_invites_token_hash_unique" UNIQUE("token_hash")
);--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "ac_access_invites" ADD CONSTRAINT "ac_access_invites_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "ac_access_invites" ADD CONSTRAINT "ac_access_invites_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "ac_access_invites" ADD CONSTRAINT "ac_access_invites_used_by_user_id_fk" FOREIGN KEY ("used_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "ac_access_invites_org_live_uniq" ON "ac_access_invites" USING btree ("org_id") WHERE "used_at" IS NULL AND "revoked_at" IS NULL;--> statement-breakpoint
ALTER TABLE "session" ADD COLUMN IF NOT EXISTS "actingOrgId" uuid;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "session" ADD CONSTRAINT "session_actingOrgId_organizations_id_fk" FOREIGN KEY ("actingOrgId") REFERENCES "public"."organizations"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;
