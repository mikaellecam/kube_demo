/**
 * "This person stopped being part of this org" signals, consumed by
 * modules/ac-access to take away their dashboard access.
 *
 * Events rather than a direct call because the emitters (memberships,
 * ac-structure) sit below ac-access in the module graph, and ac-access already
 * depends on them.
 *
 * Emitted with `emitAsync` and awaited, so the revocation has landed before the
 * response goes out: "Passer en alumni" must cut access on the very next request.
 */

/** A roster row was archived ("Retirer de l'effectif"). */
export const ORG_MEMBERSHIP_ARCHIVED = "memberships.org-membership.archived" as const;

/** A person was recorded as an alumnus ("Passer en alumni", or the passation). */
export const AC_ALUMNUS_RECORDED = "ac-structure.alumnus.recorded" as const;

export interface AcMembershipEndedPayload {
  orgId: string;
  studentId: string;
  /** The login that caused it, for `ac_access.revoked_by`. Null for system paths. */
  userId: string | null;
}
