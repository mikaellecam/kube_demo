-- Local account kill switch, independent of Authentik.
--
-- Group membership is only read at sign-in, and better-auth slides a session's
-- expiry forward on activity, so removing someone from a group in Authentik has
-- no effect on a session already issued and that session never expires on its
-- own. This column lets the SessionGuard refuse an account on the very next
-- request, and stops it signing back in.
--
-- Nullable with no default: NULL means enabled, which keeps every existing row
-- enabled without a backfill.
ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "disabledAt" timestamp with time zone;
--> statement-breakpoint
-- The guard reads this per request for authenticated users; the lookup is by
-- primary key, so no additional index is needed.
COMMENT ON COLUMN "user"."disabledAt" IS
  'When set, the account is refused by the SessionGuard and cannot sign in. Local to this app; does not disable the Authentik account.';
