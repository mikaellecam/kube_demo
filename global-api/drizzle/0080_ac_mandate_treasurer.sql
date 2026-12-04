-- Treasurer on an A&C term of office, alongside the president.
--
-- The mandate is where an association states who runs it, and the president was
-- only half of that: the treasurer is the other officer the BDE actually needs
-- to reach, and the one the treasury surfaces already assume exists somewhere.
--
-- Both officers become REQUIRED in the API, not here. The columns stay nullable
-- on purpose:
--   * a NOT NULL would need a backfill with invented data on any row that
--     predates it, which is exactly the kind of fabricated history migration
--     0079's header warns about;
--   * the BDE-side admin route legitimately records a partial mandate while
--     chasing an association for the rest;
--   * requirement is a product rule that will move (user management is coming),
--     and a rule that moves does not belong in a constraint that needs a
--     migration to change.
--
-- `treasurer_membership_id` is the link to a real roster row when the person has
-- an account; `treasurer_name` is the typed fallback for when they do not yet.
-- Same pair as the president, and for the same reason: an incoming bureau at the
-- rentrée may have nobody with an account, and the mandate gates document filing.
--
-- Reversal:
--   ALTER TABLE "ac_mandates" DROP COLUMN "treasurer_membership_id";
--   ALTER TABLE "ac_mandates" DROP COLUMN "treasurer_name";

ALTER TABLE "ac_mandates"
  ADD COLUMN IF NOT EXISTS "treasurer_membership_id" uuid
  REFERENCES "org_memberships"("id") ON DELETE set null;
--> statement-breakpoint
ALTER TABLE "ac_mandates" ADD COLUMN IF NOT EXISTS "treasurer_name" text;
