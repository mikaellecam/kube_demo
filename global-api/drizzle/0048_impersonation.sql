-- Impersonation redesign (common/auth + common/audit): move impersonation from
-- the old read-only X-Impersonate-Org header to server-session state, and switch
-- from org-scoped to user-based (a BDI impersonates a user; "act as an org" =
-- impersonate that org's a&c-account service account). Writes are allowed under
-- impersonation, enforced by the impersonated user's own grants.
--
--  - session.impersonatedUserId: the user a BDI is currently impersonating on
--    this session. NULL = not impersonating. Set/cleared by the impersonation
--    controller, read live by the SessionGuard. App-owned column (better-auth
--    ignores it). ON DELETE SET NULL so deleting the target just ends the view.
--  - audit_logs.impersonated_by: the real BDI behind an impersonated write
--    (userId stays the impersonated/effective actor). NULL for normal writes.

ALTER TABLE "session" ADD COLUMN IF NOT EXISTS "impersonatedUserId" text;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "session" ADD CONSTRAINT "session_impersonatedUserId_user_id_fk"
    FOREIGN KEY ("impersonatedUserId") REFERENCES "user"("id") ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint

ALTER TABLE "audit_logs" ADD COLUMN IF NOT EXISTS "impersonated_by" text;
