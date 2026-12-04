import { envOptional } from "@common/config/env";

/**
 * Where a student goes to CREATE an account, as opposed to signing in.
 *
 * This exists because the two are different destinations and only one of them
 * is reachable through OAuth. `login()` starts an authorization request, which
 * lands on Authentik's IDENTIFICATION stage: a sign-in form with a small
 * "Inscrivez-vous" link at the bottom that first-years reliably fail to find.
 * The enrollment flow is a separate flow with its own URL, and linking straight
 * to it removes the hunt rather than trying to make the link louder.
 *
 * It also removes a failure mode. Enrollment contains an asynchronous step (walk
 * to your mailbox, click a link) that routinely outlives better-auth's
 * ten-minute OAuth state, which has no configuration. Entering the flow outside
 * an authorization request means there is no state to expire; the flow's own
 * redirect stage returns the student to the dashboard afterwards, and the OAuth
 * round trip happens THEN, in seconds.
 */
const DEFAULT_FLOW_SLUG = "student-enrollment";

/**
 * Derived from `AUTHENTIK_ISSUER` rather than configured separately, so staging
 * and production are correct without anybody remembering a second variable.
 * `ENROLLMENT_FLOW_URL` overrides it whole, for an instance whose flow does not
 * live at the conventional path.
 */
export function enrollmentFlowUrl(): string {
  const override = envOptional("ENROLLMENT_FLOW_URL");
  if (override) return override;

  const issuer = envOptional("AUTHENTIK_ISSUER");
  if (!issuer) {
    // Unreachable in practice: better-auth requires this at boot, so an API
    // missing it never starts. Stated rather than assumed, because a silent
    // empty origin here would produce a redirect to a relative path.
    throw new Error("AUTHENTIK_ISSUER is required to build the enrollment URL");
  }

  const slug = envOptional("ENROLLMENT_FLOW_SLUG") ?? DEFAULT_FLOW_SLUG;
  // `.origin` deliberately: the issuer carries an application path
  // (/application/o/<app>/) that has nothing to do with the flow executor.
  return `${new URL(issuer).origin}/if/flow/${encodeURIComponent(slug)}/`;
}
