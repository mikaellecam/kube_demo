import { Injectable, CanActivate, ExecutionContext } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { AuthGroup, AuthenticatedUser, hasFullAccess, isPlatformAdmin } from "../types";
import { ALLOW_GROUPS_KEY } from "../decorators/groups.decorator";
import { BDI_ONLY_KEY } from "../decorators/bdi-only.decorator";

/**
 * Authorize a request based on @AllowGroups metadata.
 * - @BdiOnly() → TRUE `bdi` membership only, checked first (see below).
 * - No metadata → any authenticated user passes.
 * - BDI, and the bureau full-access tier, always pass regardless of the listed
 *   groups. That is what makes @AllowGroups(AuthGroup.BDI) mean "the platform
 *   admins and the bureau" rather than "the bdi group"; the surfaces where it
 *   must still mean the latter carry @BdiOnly().
 * - Otherwise the user's resolved AuthGroup must match one of the allowed groups.
 */
@Injectable()
export class GroupsGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const { user } = context.switchToHttp().getRequest<{ user?: AuthenticatedUser }>();

    // FIRST, ahead of the no-metadata early return below. This guard fails open
    // for a controller declaring no @AllowGroups, so a reserved controller that
    // ever lost its decorator would fall straight through the fail-open path and
    // never reach this test.
    const bdiOnly = this.reflector.getAllAndOverride<boolean>(BDI_ONLY_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (bdiOnly) {
      if (!user) return false;
      return isPlatformAdmin(user);
    }

    const allowed = this.reflector.getAllAndOverride<AuthGroup[]>(ALLOW_GROUPS_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);

    if (!allowed || allowed.length === 0) {
      return true;
    }

    if (!user) return false;

    if (hasFullAccess(user)) return true;
    return allowed.includes(user.group);
  }
}
