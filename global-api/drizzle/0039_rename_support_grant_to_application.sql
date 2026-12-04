-- Fold the "support" permission grant into the unified "application" grant.
-- Signalement triage (and, going forward, A&C content validation) now live
-- under modules/application, gated by @RequireGrant("application", …).
-- Safe rename: the "application" module string is new, so no (user_id, module)
-- unique-index collision is possible.
UPDATE "permission_grants" SET "module" = 'application' WHERE "module" = 'support';
