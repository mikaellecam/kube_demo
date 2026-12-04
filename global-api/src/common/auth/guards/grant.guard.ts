import { Injectable, CanActivate, ExecutionContext } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { AuthGroup, AuthenticatedUser, hasFullAccess, userHasGrant } from "../types";
import { REQUIRE_GRANT_KEY, type GrantRequirement } from "../decorators/grant.decorator";

/**
 * Enforce module-level grants from the permission_grants table.
 * - No metadata → no check.
 * - BDI, the bureau full-access tier, and AC_ACCOUNT bypass (see below).
 * - Otherwise the user must hold the required (module, level) grant.
 *
 * Module grants partition what BDE *staff* may do. They are not the gate for an
 * A&C service account: that login is provisioned in Authentik with a group and an
 * `org_id` and nothing else, holds zero rows in permission_grants by design, and
 * every controller admitting it either scopes to `effectiveOrgId(user)` taken from
 * the session or refuses outright. Requiring a grant there only produced 403s on
 * the account's own pages, and any grant hand-issued to work around that is wiped
 * by the annual `POST /api/permissions/reset`, which makes no group exception.
 *
 * GUARD-LEVEL ONLY. `userHasGrant()` must keep returning false for these accounts
 * and no grant may be synthesized onto `user.grants` in the SessionGuard. Services
 * call `userHasGrant` directly, and two of those calls would hand an A&C exactly
 * what the service-account runbook forbids:
 *   - `member-card.service.ts` gates standing scanner access, which reveals any
 *     student's full identity;
 *   - `registrations.service.ts` returns early on a member-card grant BEFORE the
 *     own-event ownership check, so an A&C could scan any org's event door.
 * Which routes an A&C may reach is therefore decided by `@AllowGroups` alone; the
 * inventory assertion in `grant-coverage.spec.ts` pins that set.
 *
 * The bureau full-access tier ("Accès complet") is the opposite case, and the
 * asymmetry is deliberate: its bypass is NOT guard-level only, it lives in
 * `userHasGrant` too. So it does reach the two calls named above. That is
 * intended — the tier is a named BDE officer (président, VP, secrétaire), not a
 * credential shared across a club bureau — and it is the point of the tier:
 * everything the BDI sees, minus the platform-admin core, which is marked
 * @BdiOnly() and refuses it.
 *
 * Under impersonation the request is resolved AS the impersonated user
 * (SessionGuard), so `user.group`/`user.grants` are theirs. A BDI impersonating an
 * A&C is not the BDI group here, so the BDI bypass does not apply to them; they
 * take the AC_ACCOUNT path instead and are held to that account's org scoping. That
 * is what makes "agir en tant que" behave like the A&C it is acting as.
 */
@Injectable()
export class GrantGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const requirement = this.reflector.getAllAndOverride<GrantRequirement>(REQUIRE_GRANT_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);

    if (!requirement) return true;

    const { user } = context.switchToHttp().getRequest<{ user?: AuthenticatedUser }>();
    if (!user) return false;

    // BDI, and a BDE staff login holding "Accès complet", always pass (note: an
    // impersonating BDI is resolved as the target, so this bypass applies to
    // the TARGET's standing, not the impersonator's).
    if (hasFullAccess(user)) return true;

    // A&C service accounts hold no grants by design — see the class doc comment.
    if (user.group === AuthGroup.AC_ACCOUNT) return true;

    // An array requirement is satisfied by ANY of its modules at the given level.
    const modules = Array.isArray(requirement.module) ? requirement.module : [requirement.module];
    return modules.some((module) => userHasGrant(user, module, requirement.level));
  }
}
