-- Who inside an organization may act on its money.
--
-- Migrations 0092-0093 built the machinery: every ledger row says whose books it
-- is on, and the database refuses to mix them. Nothing yet decides who inside
-- the org may look. This column does.
--
-- Note on DEFAULT: adding a column WITH a default fills every existing row with
-- it, which is normally the trap (see the `transactions.verified` lesson). Here
-- it is precisely what is wanted: nobody holds treasury access until an officer
-- grants it, so backfill and intent coincide.

-- ── ac_access.treasury_access ───────────────────────────────
-- A second toggle beside the existing one. Dashboard access lets somebody act
-- for the org; this lets them act on its MONEY: the ledger, the bank account,
-- the caisse, NDF validation and the IBAN reveal that goes with it.
--
-- Separate because the two populations genuinely differ. Everyone on the bureau
-- may want to post an event or edit the fiche; the accounts are the trésorier's
-- and the président's business, and the IBAN of a member claiming a
-- reimbursement is not something a whole rotating bureau should reach.
--
-- Boolean only, with no granted_at/granted_by: the grant and revoke routes both
-- carry `@Audit({ entityType: "ac_access" })`, so who changed it and when is
-- already recorded, and a second copy would be the one that goes stale.
ALTER TABLE "ac_access"
  ADD COLUMN IF NOT EXISTS "treasury_access" boolean NOT NULL DEFAULT false;
