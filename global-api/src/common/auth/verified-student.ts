/**
 * The single rule deciding whether a student may INTERACT with the app, as
 * opposed to merely reading it.
 *
 * Interaction means event registration and shotguns, the member card, and
 * subscription/notification preferences. Everything the BDE publishes stays
 * readable regardless: the point is to keep an account that nobody has tied to
 * INSA from taking a shotgun slot, not to hide the news feed.
 *
 * Two ways to pass, and the second is not a loophole but the reason the first
 * is enforceable at all:
 *
 *  - the school address is PROVEN (they entered the code mailed to it), or
 *  - the grace window has not expired yet.
 *
 * Without the grace window this rule would lock out exactly the people it was
 * built for. 1A and 3A entrants sign up with a personal address BECAUSE the
 * school has not given them a mailbox, so on day one none of them can prove
 * anything, and the rentrée is the stretch where the app matters most.
 *
 * Deliberately NOT part of this rule: cotisation. Cotisants get discounts, not
 * access, and nothing in the app should ever be reachable only by paying.
 */
export interface StudentAccessState {
  schoolEmailVerifiedAt: Date | string | null;
  accessGraceUntil: Date | string | null;
}

export function canStudentInteract(
  state: StudentAccessState | null | undefined,
  now: Date = new Date(),
): boolean {
  if (!state) return false;
  if (state.schoolEmailVerifiedAt) return true;
  if (!state.accessGraceUntil) return false;
  return new Date(state.accessGraceUntil).getTime() > now.getTime();
}
