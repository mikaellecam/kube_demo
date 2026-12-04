import { AuthGroup } from "./types";

/**
 * Who counts as a person, and how far through their profile they are.
 *
 * Both answers used to be spelled `group === AuthGroup.STUDENTS`, in two places
 * that had to agree and did not. That worked while a BDE member was a second
 * identity who only ever used the dashboard. It stopped working when the BDE
 * Google account became the single account for both surfaces: the mobile
 * onboarding refuses without a fiche, and a BDE login was never given one.
 *
 * Pure functions, same shape as `verified-student.ts`, so the rules are testable
 * without standing up a guard.
 */

type IdentityKind = "STUDENT" | "STAFF";

/**
 * Which surface a login signs in on, recorded on `student_identities.kind`.
 *
 * A BDE login is STAFF even when it is the person's only identity: the column
 * describes the login, not the person, and a BDI reading a fiche needs to see
 * which of someone's accounts is which.
 */
export function identityKindFor(group: AuthGroup): IdentityKind {
  return group === AuthGroup.STUDENTS ? "STUDENT" : "STAFF";
}

/**
 * "This person has not finished their profile yet."
 *
 * Answered from `onboarded_at`, which both surfaces stamp: the mobile
 * personal-info step and the dashboard's first-login form. Deliberately NOT
 * answered from "has a fiche" — SessionGuard auto-claims one for every non-role
 * login, so a fiche exists from the very first request and cannot distinguish
 * someone who has filled the form from someone who has not.
 *
 * Positions are excluded rather than gated. `bdi@` and every A&C service account
 * are handed to the next holder each mandate, the API refuses to give them a
 * fiche at all, and a `true` here would strand them on a form they can never
 * complete, with no way back into the dashboard.
 */
export function needsOnboarding(
  user: { isRoleAccount: boolean; group: AuthGroup },
  student: { onboardedAt: Date | null } | null | undefined,
): boolean {
  if (user.isRoleAccount) return false;
  if (user.group === AuthGroup.AC_ACCOUNT) return false;
  return !student?.onboardedAt;
}
