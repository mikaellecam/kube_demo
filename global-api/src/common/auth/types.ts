/**
 * The four V0 Authentik groups. Per dashboard-spec.md §3.2, each user belongs
 * to exactly one of these. Membership is the gate for accessing the dashboard;
 * fine-grained module access is gated separately by the permission_grants
 * table (see modules/permissions).
 */
export enum AuthGroup {
  BDI = "BDI", // bdi — full admin
  BDE_STAFF = "BDE_STAFF", // bde-staff — allowed in, sees what was granted
  // An organization's credential: the legacy shared `a&c-account` login, or a
  // PERSON acting for an org they hold `ac_access` to (SessionGuard substitutes
  // this group for the session). Either way the request is scoped to `orgId`.
  AC_ACCOUNT = "AC_ACCOUNT",
  STUDENTS = "STUDENTS", // students — blocked from the dashboard
}

/**
 * Permission levels per module. `write` implies `read`.
 */
export enum GrantLevel {
  READ = "read",
  WRITE = "write",
}

/**
 * Map raw Authentik group names → application AuthGroup.
 * The order of priority matters when a user is in multiple groups: BDI wins,
 * then a&c-account, then bde-staff, then students.
 */
export const GROUP_NAME_TO_AUTH_GROUP: Record<string, AuthGroup> = {
  bdi: AuthGroup.BDI,
  bde: AuthGroup.BDE_STAFF,
  "a&c-account": AuthGroup.AC_ACCOUNT,
  students: AuthGroup.STUDENTS,
};

/**
 * Resolve the user's primary AuthGroup from raw Authentik group names.
 * BDI elevation wins over base bde-staff membership.
 */
export function resolveAuthGroup(rawGroups: string[]): AuthGroup | null {
  if (rawGroups.includes("bdi")) return AuthGroup.BDI;
  if (rawGroups.includes("a&c-account")) return AuthGroup.AC_ACCOUNT;
  if (rawGroups.includes("bde")) return AuthGroup.BDE_STAFF;
  if (rawGroups.includes("students")) return AuthGroup.STUDENTS;
  return null;
}

/**
 * Whether this login is DERIVABLY a position rather than a person.
 *
 * This is not a new policy: migration `0068_student_identities.sql:34-37`
 * already flagged exactly these rows (`"orgId" IS NOT NULL OR email = bdi@…`).
 * That ran once, so every account provisioned afterwards fell back to the
 * manual UPDATE. This makes the same rule continuous.
 *
 * Both signals come from the OIDC claim chain and are checked because they fail
 * differently. `a&c-account` is the stronger one: a login carrying it IS a
 * shared bureau credential by definition, and if the claim ever went missing
 * `resolveAuthGroup` returns null and the request 403s, so the account cannot
 * act at all. `orgId` is kept because it is what 0068 used and it catches a
 * login bound to an org through some future path that does not use the group.
 *
 * Deliberately NOT derived from the email domain. `@ac.bde-insa-hdf.com` is a
 * naming convention typed by hand in Authentik and enforced by nothing, so a
 * typo would silently produce a linkable position account — the same failure
 * shape as a mistyped `orgId`. It is also already load-bearing for
 * `needsOnboarding` (dashboard `types/auth.ts`), and hanging a second security
 * decision off the same string doubles what one edit there can break.
 *
 * `bdi@` is NOT derivable: it sits in the `bdi` group alongside real people.
 * It stays a manual flag.
 */
export function derivesRoleAccount(groups: string[], orgId: string | null): boolean {
  return orgId != null || groups.includes("a&c-account");
}

/**
 * A single permission grant attached to a user.
 */
export interface PermissionGrant {
  module: string;
  level: GrantLevel;
}

/**
 * The real BDI behind an impersonated request. Present on `request.user` ONLY
 * while a BDI is impersonating; the rest of the AuthenticatedUser fields are
 * the IMPERSONATED user's. Carried for audit attribution (writes log the
 * impersonated user as actor + this BDI as `impersonatedBy`).
 */
export interface Impersonator {
  sub: string;
  email: string;
  name: string;
}

/**
 * Authenticated user payload. When a BDI is impersonating, every field here is
 * the IMPERSONATED user's (sub/group/orgId/grants) — the request is resolved AS
 * that user, so all group/grant checks and org scoping apply to them. The real
 * BDI is preserved separately in `impersonator` for attribution. When not
 * impersonating, `impersonator` is null/undefined and the fields are the
 * caller's own. `orgId` is populated only for AC_ACCOUNT users: an impersonated
 * A&C service account, or a person acting for an A&C (modules/ac-access), whose
 * `sub`/`email`/`name` stay their own while `group`/`orgId` become the org's.
 */
export interface AuthenticatedUser {
  sub: string;
  email: string;
  name: string;
  groups: string[];
  group: AuthGroup;
  orgId: string | null;
  /**
   * This login is a POSITION, not a person (`bdi@`, `a&c-account`). It may
   * authenticate and hold grants, but may never be linked to a `students` row —
   * doing so would hand the next holder the previous person's card, cotisation
   * and profile.
   */
  isRoleAccount: boolean;
  /**
   * "Accès complet (bureau)" — the app-side BDI-equivalent tier, toggled per
   * login from /permissions so the BDE bureau does not have to join the
   * Authentik `bdi` group (which is is_superuser there).
   *
   * RAW. Read `hasFullAccess(user)`, never this field: authority also requires
   * the BDE_STAFF group, and that condition is what keeps a hand-written row on
   * an a&c-account inert.
   */
  fullAccess: boolean;
  grants: PermissionGrant[];
  /**
   * What a PERSON acting for an A&C holds on their access row, per module.
   * Set by SessionGuard for that case only, and absent for every other session
   * (the legacy shared login, impersonation, the BDE), which the A&C module
   * gate leaves alone. Never mirrored into `grants`.
   *
   * The STORED levels: an officer holds write everywhere by role, which this
   * does not show. Decide with `AcAccessService.allows`, never off this field.
   */
  acLevels?: AcLevels;
  /** The real BDI when this request is impersonating; null/absent otherwise. */
  impersonator?: Impersonator | null;
}

/**
 * The modules of an A&C space, each given per person on `ac_access`
 * (GENERAL-108). Unrelated to the BDE's `permission_grants` modules: an A&C
 * never holds one of those.
 */
export const AC_MODULES = [
  "application",
  "events",
  "treasury",
  "organisation",
  "inventory",
] as const;
export type AcModuleKey = (typeof AC_MODULES)[number];
/** Null is no access to that module. */
export type AcLevels = Record<AcModuleKey, GrantLevel | null>;

/** Whether a held level covers the one needed. `write` implies `read`. */
export function levelCovers(held: GrantLevel | null | undefined, needed: GrantLevel): boolean {
  return held === GrantLevel.WRITE || (held === GrantLevel.READ && needed === GrantLevel.READ);
}

/** Whether this request is being made under impersonation. */
export function isImpersonating(user: AuthenticatedUser): boolean {
  return Boolean(user.impersonator);
}

/**
 * The org whose data a request should see. Since an impersonating request is
 * resolved AS the impersonated user, this is simply the (effective) user's own
 * bound org — the impersonated A&C service account carries the target org in
 * `orgId`. Null for BDI/BDE_STAFF (no bound org).
 */
export function effectiveOrgId(user: AuthenticatedUser): string | null {
  return user.orgId;
}

/**
 * The platform-admin core: TRUE Authentik `bdi` membership, nothing else.
 *
 * Gates the four surfaces that hand over the platform rather than run it —
 * permission grants (PermissionsController), impersonation, account
 * disable/enable plus session revocation (AdminUsersController), and the GDPR
 * deletion queue. Enforced by @BdiOnly() in GroupsGuard.
 *
 * Use this ONLY for those four. Every other "may they see the whole platform"
 * question is `hasFullAccess`.
 */
export function isPlatformAdmin(user: AuthenticatedUser | null | undefined): boolean {
  return user?.group === AuthGroup.BDI;
}

/**
 * BDI-equivalent authority: the `bdi` group, or a BDE_STAFF login carrying the
 * app-side "Accès complet (bureau)" switch.
 *
 * The BDE_STAFF condition is defence in depth, not a formality. Without it a
 * `full_access` row hand-written onto an a&c-account would enter the BDI branch
 * of resolveTargetOrg / resolveAuthoringOrg / resolveOrg and let one club's
 * shared credential read and write every OTHER club's roster, fiche, map pin
 * and themes via ?orgId= — the exact scoping the A&C service accounts exist to
 * enforce. A students row would satisfy the bypasses on @AllowStudents()
 * routes. Both are refused by the API (AccountFlagsService) and both are inert
 * anyway because of this line; keep both halves.
 *
 * BDI is refused by the API too: setting the flag on a bdi login is a no-op
 * today and an escalation at passation, when removing them from the group would
 * leave them owner-equivalent with nothing in the UI saying so.
 */
export function hasFullAccess(user: AuthenticatedUser | null | undefined): boolean {
  if (!user) return false;
  if (user.group === AuthGroup.BDI) return true;
  return user.group === AuthGroup.BDE_STAFF && user.fullAccess;
}

/**
 * BDE or BDI membership as Authentik records it, surviving an A&C acting session.
 *
 * Read the RAW `groups`, not `group`/`grants`/`fullAccess`: while a person acts
 * for an A&C, SessionGuard rewrites `group` to AC_ACCOUNT and zeroes both
 * `grants` and `fullAccess` for the duration, so `hasFullAccess()` and
 * `userHasGrant()` would both answer "no" for a BDE treasurer sitting in their
 * club's space. `groups` is the one field that still carries the truth
 * underneath, which is why the dashboard's space switcher reads it too.
 *
 * This answers "what is this person underneath?", never "may they do X here".
 * Authority stays with hasFullAccess/userHasGrant.
 */
export function isBdeStaffUnderneath(user: AuthenticatedUser | null | undefined): boolean {
  if (!user) return false;
  return user.groups.includes("bde") || user.groups.includes("bdi");
}

/**
 * Whether the user has at least the requested level for the module.
 * BDI, and the bureau full-access tier, bypass all grant checks.
 */
export function userHasGrant(
  user: AuthenticatedUser | null | undefined,
  module: string,
  level: GrantLevel = GrantLevel.READ,
): boolean {
  if (!user) return false;
  if (hasFullAccess(user)) return true;
  const grant = user.grants.find((g) => g.module === module);
  if (!grant) return false;
  if (level === GrantLevel.READ) return true; // any grant covers read
  return grant.level === GrantLevel.WRITE;
}
