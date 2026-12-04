-- Proven school addresses, and read-only accounts until one exists.
--
-- WHY: 1A and 3A entrants have no @insa-hdf.fr mailbox at the rentrée, so
-- Authentik's enrollment (which activates an account only after a link is
-- clicked) cannot work for them. They now enroll with a personal address, which
-- proves they can read THAT mailbox but says nothing about INSA membership. The
-- school address is proven later, by a six-digit code mailed to it.
--
-- The four pieces below exist to keep one invariant true: `school_email` only
-- ever holds an address somebody proved they can read. It is a MATCHING key in
-- StudentResolverService, so an unproven value there lets one person's login
-- attach to another person's record — the takeover primitive from the pre-prod
-- audit. `personal_email` is the unproven half, and is deliberately matched on
-- by nothing.

ALTER TABLE "students" ADD COLUMN IF NOT EXISTS "school_email_verified_at" timestamp with time zone;
ALTER TABLE "students" ADD COLUMN IF NOT EXISTS "personal_email" text;
ALTER TABLE "students" ADD COLUMN IF NOT EXISTS "access_grace_until" timestamp with time zone;

CREATE TABLE IF NOT EXISTS "email_verifications" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "student_id" uuid NOT NULL REFERENCES "students"("id") ON DELETE CASCADE,
  "email" text NOT NULL,
  "code_hash" text NOT NULL,
  "expires_at" timestamp with time zone NOT NULL,
  "attempts" integer DEFAULT 0 NOT NULL,
  "consumed_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);

-- Both indexes serve rate-limit windows, not just lookups. The second is keyed
-- on the ADDRESS rather than the caller so many accounts cannot combine to
-- flood one mailbox, which is the nuisance case when somebody enters an address
-- that is not theirs.
CREATE INDEX IF NOT EXISTS "email_verifications_student_idx"
  ON "email_verifications" ("student_id", "created_at");
CREATE INDEX IF NOT EXISTS "email_verifications_email_idx"
  ON "email_verifications" ("email", "created_at");

-- Backfill 1 — stamp the addresses that were ALREADY proven.
--
-- Restricted to live STUDENT identities on purpose. That kind is minted only by
-- SessionGuard.autoClaimStudent from the address Authentik put in the token, and
-- Authentik only issues a token after the enrollment link was clicked.
--
-- Being precise about how strong that is: Authentik allows self-service email
-- edits and does NOT verify them, so somebody could in principle have activated
-- on one address and switched to another before their first API request. This
-- backfill is therefore a deliberate TRUST decision about the existing
-- population, not a proof — taken because that attack requires intent nobody has
-- had a reason to form yet, and because the alternative is making every current
-- student re-verify. It is also exactly why nothing going FORWARD stamps this
-- column from a domain check: only the code flow does.
--
-- STAFF identities are excluded because `complete-profile` lets a BDE member
-- TYPE a school address and self-assert it ("nothing here proves the typed
-- @insa-hdf.fr belongs to the caller"), and cotisation ghosts / BDI-created
-- fiches carry a staff-typed address too. Stamping either would launder an
-- assertion into a proof, which is the one thing this whole change is against.
UPDATE "students" s
SET "school_email_verified_at" = now()
WHERE s."school_email" IS NOT NULL
  AND s."archived_at" IS NULL
  AND lower(s."school_email") LIKE '%@insa-hdf.fr'
  AND EXISTS (
    SELECT 1 FROM "student_identities" i
    WHERE i."student_id" = s."id"
      AND i."kind" = 'STUDENT'
      AND i."revoked_at" IS NULL
  );

-- Backfill 2 — move any NON-school address out of the matching key.
--
-- Enrollment has never actually enforced a domain (the @insa-hdf.fr on the
-- Authentik prompt is a label, and the only policy on that stage rewrites
-- username from email), so a personal address could already have landed in
-- `school_email`. It is that student's own proven address, so nothing is lost by
-- moving it — but leaving it would break the invariant on day one.
--
-- Same restriction, same reason: only rows whose address came from a student
-- sign-in, never a staff-typed one.
UPDATE "students" s
SET "personal_email" = lower(s."school_email"),
    "school_email" = NULL
WHERE s."school_email" IS NOT NULL
  AND s."archived_at" IS NULL
  AND lower(s."school_email") NOT LIKE '%@insa-hdf.fr'
  AND EXISTS (
    SELECT 1 FROM "student_identities" i
    WHERE i."student_id" = s."id"
      AND i."kind" = 'STUDENT'
      AND i."revoked_at" IS NULL
  );

-- Backfill 3 — give the existing population a grace window.
--
-- Interaction (event registration, member card, subscriptions) requires a proven
-- address OR an unexpired grace. Measured from NOW rather than from the row's
-- creation because nobody could have verified before this migration existed;
-- dating it from `created_at` would lock out the entire current population the
-- moment the guard ships.
--
-- Only claimed, unarchived people: an unclaimed ghost has nobody to lock out.
UPDATE "students" s
SET "access_grace_until" = now() + interval '60 days'
WHERE s."archived_at" IS NULL
  AND s."access_grace_until" IS NULL
  AND EXISTS (
    SELECT 1 FROM "student_identities" i
    WHERE i."student_id" = s."id"
      AND i."revoked_at" IS NULL
  );
