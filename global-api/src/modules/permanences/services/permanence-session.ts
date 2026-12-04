import {
  GrantLevel,
  hasFullAccess,
  userHasGrant,
  type AuthenticatedUser,
} from "@common/auth/types";

/**
 * Pure session rules. No DI, no database, so the two decisions that matter (when
 * a session is over, and who may undo one) are directly testable.
 */

/**
 * How long a session stays open after the last payment before it closes itself.
 *
 * Known ceiling: a lull longer than this splits one shift into two sessions and
 * therefore two ledger lines. Both land in the treasurer's queue and neither is
 * wrong, just untidy. Raise this one number if that ever annoys anybody.
 */
export const AUTO_CLOSE_AFTER_MS = 60 * 60 * 1000;

export interface SessionTiming {
  openedAt: Date;
  /** Null for a session that was opened and never took a payment. */
  lastPaymentAt: Date | null;
}

/**
 * The instant a session becomes stale, and the instant it is stamped closed at.
 *
 * Measured from the last payment rather than from now, so the recorded close
 * time is when the table actually went quiet, not when somebody happened to load
 * a page. An empty session falls back to `openedAt`, which is what clears a
 * session opened by a misclick.
 */
export function staleAt(s: SessionTiming): Date {
  const from = s.lastPaymentAt ?? s.openedAt;
  return new Date(from.getTime() + AUTO_CLOSE_AFTER_MS);
}

/** Strictly after, so the boundary instant itself is still open. */
export function isStale(now: Date, s: SessionTiming): boolean {
  return now.getTime() > staleAt(s).getTime();
}

/**
 * Who may reopen a permanence session, which is what unblocks correcting a
 * payment inside it.
 *
 * The stand has no module grant: it is held by whoever is free that hour, so
 * recording is open to every BDE account and correcting has to follow it, or a
 * staffer who takes 15 EUR as Lydia instead of espèces has to go and find a BDI.
 *
 * The line is the ledger, not the person. Before the treasurer has imported the
 * session, nothing has reached compta détaillée and reopening is a typo fix the
 * stand owns. Once imported, reopening means unwinding ledger lines and a caisse
 * movement that are already in the accounts, which is an accounting correction
 * and belongs to whoever keeps the accounts.
 *
 * Hence the two arms, the same pair as `canUnwindCotisation`: the bureau tier
 * (`hasFullAccess`) and the treasurer, whose authority is the `treasury` WRITE
 * grant rather than the bureau flag. Both are named in the refusal message, so
 * both have to actually work.
 *
 * `isPlatformAdmin` would be wrong here: it is reserved for the four
 * platform-handover surfaces and would 403 the président/VP tier the flag exists
 * to serve.
 */
export function canReopenPermanenceSession(
  actor: AuthenticatedUser | null | undefined,
  imported: boolean,
): boolean {
  if (!actor) return false;
  if (!imported) return true;
  return hasFullAccess(actor) || userHasGrant(actor, "treasury", GrantLevel.WRITE);
}
