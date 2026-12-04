-- Account deletions (modules/account) — a tracking record kept AFTER a
-- self-service account deletion. Captures the Authentik subject before the local
-- `user` mirror is wiped, so a BDE admin can complete the erasure manually in
-- Authentik (the backend has no Authentik admin API). Deliberately NOT FK'd (the
-- user row is deleted; the student row is anonymised but kept). Greenfield.

CREATE TABLE IF NOT EXISTS "account_deletions" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "user_id" text NOT NULL,
  "student_id" uuid,
  "authentik_subject" text,
  "requested_at" timestamp with time zone DEFAULT now() NOT NULL,
  "authentik_deleted_at" timestamp with time zone
);
