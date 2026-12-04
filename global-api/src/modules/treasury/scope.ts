/**
 * Whose books a treasury query touches.
 *
 * Until the A&C treasury module there was one ledger, the BDE's, and no query
 * needed to say so. Associations now keep their own books in the same tables
 * (an ASSOCIATION is legally independent and banks its own money, so the BDE
 * ledger says nothing true about what it holds), separated by
 * `owner_org_id`. Every read and write against `transactions`, `bank_entries`,
 * `bank_account_config` and `cash_registers` must therefore say which set of
 * books it means.
 *
 * It is a BRANDED string rather than a plain one so that a controller cannot
 * hand a service an org id taken from the request. The only two ways to obtain
 * a `TreasuryScope` are the constructors below: one names the BDE, the other
 * reads the session. That turns "the org id comes from the session, never from
 * the client" from a convention every new endpoint has to remember into
 * something `tsc` refuses to compile.
 *
 *   const scope = bdeScope(await this.orgs.umbrellaOrgId());   // the BDE's books
 *   const scope = orgScope(user);                              // the caller's own
 *
 * Distinct from a spending entity's `parentOrgId`, which is the ANALYTIC axis:
 * what the money was for. A club's spend is `owner = UMBRELLA` on an entity
 * parented to the club, because the BDE holds the money and the club is only
 * the line it is attributed to. Reading one for the other is the whole class of
 * bug this type exists to prevent.
 */
export type TreasuryScope = string & { readonly __treasuryScope: unique symbol };

/** The BDE's own books. Takes the UMBRELLA org id, which `OrganizationsService.umbrellaOrgId()` resolves. */
export function bdeScope(umbrellaOrgId: string): TreasuryScope {
  return umbrellaOrgId as TreasuryScope;
}

/**
 * The books of the organization a caller is acting for.
 *
 * Deliberately takes the whole user rather than an org id, so that the only
 * source is `effectiveOrgId`, which `SessionGuard` populates and no request
 * body can reach.
 */
export function orgScope(orgIdFromSession: string): TreasuryScope {
  return orgIdFromSession as TreasuryScope;
}

/**
 * Does this organization keep its own books?
 *
 * An ASSOCIATION is legally independent with its own bank account, so its money
 * is genuinely its own and the BDE ledger says nothing true about it. A CLUB's
 * money sits on the BDE's accounts, which is why a club reads the BDE ledger
 * rather than one of its own.
 *
 * Deliberately derived from `type` rather than stored as a column: the decision
 * is one policy for every association, so a per-org flag would be a switch
 * nobody ever flips. It lives in one function so that if a staged rollout is
 * ever wanted, this is the only place that changes.
 */
export function ownBooks(orgType: string): boolean {
  return orgType === "ASSOCIATION";
}
