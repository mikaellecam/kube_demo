import {
  GrantLevel,
  hasFullAccess,
  userHasGrant,
  type AuthenticatedUser,
} from "@common/auth/types";

/**
 * Who may unwind a recorded cotisation.
 *
 * The register has no module grant: the permanence stand is held by whoever is
 * free that hour, so recording is open to every BDE account. Undoing has to
 * follow it, or a staffer who picks the wrong name has to go and find a BDI.
 *
 * The line is the batch, not the person. While the day's compta batch is still
 * open, archiving just shrinks a line nobody has looked at yet: that is a typo
 * fix and the stand owns it. Once the treasurer has verified the line or
 * matched it to a bank entry, the batch is settled and archiving instead posts
 * a compensating expense into accounts that are already signed off. That is an
 * accounting correction, and it belongs to whoever keeps the accounts.
 *
 * Hence the two arms: the bureau tier (`hasFullAccess`) and the treasurer,
 * whose authority is the `treasury` WRITE grant rather than the bureau flag,
 * exactly as for NDF validation. Both are named in the refusal message, so both
 * have to actually work.
 *
 * `isPlatformAdmin` would be wrong here: it is reserved for the four
 * platform-handover surfaces and would 403 the président/VP tier the flag
 * exists to serve.
 *
 * `userHasGrant` is safe for an A&C service account. Their bypass is
 * guard-level only and this function never sees them anyway, because the
 * controller's class-level @AllowGroups keeps the whole register to BDI and BDE
 * staff.
 */
export function canUnwindCotisation(
  actor: AuthenticatedUser | null | undefined,
  batchSettled: boolean,
): boolean {
  if (!actor) return false;
  if (!batchSettled) return true;
  return isCotisationTreasuryAuthority(actor);
}

/**
 * "Whoever keeps the accounts": the bureau tier, or the treasurer by grant.
 *
 * Extracted so the two rules that need it cannot drift apart. Both are about
 * the same thing, a cotisation touching the compta détaillée in a way the stand
 * has no business deciding:
 *
 * - unwinding one out of a settled batch, which posts a compensating expense;
 * - stating the payment DAY at creation, which chooses the batch the money
 *   lands in, the date on the ledger line, and now the mandate year the
 *   cotisation buys.
 *
 * `isPlatformAdmin` would be wrong for the same reason as above: it is reserved
 * for the four platform-handover surfaces and would 403 the président/VP tier
 * the flag exists to serve.
 */
export function isCotisationTreasuryAuthority(
  actor: AuthenticatedUser | null | undefined,
): boolean {
  if (!actor) return false;
  return hasFullAccess(actor) || userHasGrant(actor, "treasury", GrantLevel.WRITE);
}
