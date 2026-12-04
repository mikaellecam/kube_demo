import { envInt } from "@common/config/env";

/**
 * How long a person keeps full access to the app before their school address
 * has to be proven.
 *
 * Interaction (event registration, member card, subscriptions) requires a
 * proven `@insa-hdf.fr` / `@uphf.fr` address. But the reason personal addresses
 * are accepted at all is that 1A and 3A entrants have no mailbox at the
 * rentrée, so requiring one immediately would lock out exactly the cohort the
 * change exists for. The grace window is the bridge, and it is measured from
 * when the person first got a login rather than from a fixed date so that
 * someone who joins late still gets a full window.
 *
 * Configurable because the right length is a UPHF provisioning question nobody
 * here can answer yet: it has to outlast however long the school takes to hand
 * out mailboxes, and that is the number we do not have.
 */
export const DEFAULT_GRACE_DAYS = 60;

/** The end of a fresh grace window, starting now. */
export function graceUntilFromNow(): Date {
  const days = envInt("UNVERIFIED_GRACE_DAYS", DEFAULT_GRACE_DAYS);
  return new Date(Date.now() + days * 24 * 60 * 60 * 1000);
}
