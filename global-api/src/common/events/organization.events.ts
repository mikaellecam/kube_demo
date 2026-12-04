/**
 * Organization lifecycle events.
 *
 * There is exactly one today, and it exists to break a module cycle rather than
 * for the usual "the emitter does not care what happens next" reason. Seeding a
 * new club's role catalogue belongs to modules/ac-structure, which already
 * imports modules/organizations for the mandate service; having
 * OrganizationsService call back into it would close the loop.
 *
 * Consequence to know about: the listener is fire and forget, so a failure
 * leaves the org with an empty catalogue rather than failing the creation. That
 * is why `ensureDefaultRoles` is idempotent and why the dashboard exposes
 * "Réinitialiser les rôles par défaut". Seeding lazily on read would have been
 * the other way out and is deliberately not taken: a read path that writes is
 * the trap `settleDuePassations` and `isBatchSettled` were both written to
 * avoid.
 */
export const ORGANIZATION_CREATED = "organizations.organization.created" as const;

export interface OrganizationCreatedPayload {
  orgId: string;
  /** OrganizationType. Only CLUB and ASSOCIATION get a role catalogue. */
  type: string;
}
