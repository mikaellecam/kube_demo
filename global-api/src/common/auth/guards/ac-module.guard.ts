import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from "@nestjs/common";
import { ModuleRef, Reflector } from "@nestjs/core";
import type { Request } from "express";
import { AcAccessService } from "@modules/ac-access/services/ac-access.service";
import { GrantLevel, levelCovers, type AcModuleKey, type AuthenticatedUser } from "../types";
import { AC_MODULE_KEY } from "../decorators/ac-module.decorator";
import { READ_METHODS } from "./charter-write-block.guard";

const MODULE_LABELS: Record<AcModuleKey, string> = {
  application: "Application",
  events: "Événements",
  treasury: "Trésorerie",
  organisation: "Organisation",
  inventory: "Inventaire",
};

/**
 * Holds a person acting for an A&C to what the officers gave them per module
 * (GENERAL-108): read for a GET, write for anything else, on every route
 * carrying `@AcModule`.
 *
 * Only ever narrows a request carrying `acLevels`, which SessionGuard sets for a
 * person acting for an org and for nobody else. The legacy shared login, an
 * impersonating BDI and the BDE pass untouched, exactly as before the levels
 * existed. Never folded into GrantGuard: an A&C must not hold a module grant,
 * see the A&C access page on Plane.
 *
 * Decided in memory from the levels SessionGuard already loaded; only a request
 * they do not cover pays for the officer lookup in `allows`.
 */
@Injectable()
export class AcModuleGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    // Resolved lazily, as in SessionGuard, to break the auth <-> ac-access cycle.
    private readonly moduleRef: ModuleRef,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<Request & { user?: AuthenticatedUser }>();
    const user = request.user;
    if (!user?.acLevels) return true;

    const module = this.reflector.getAllAndOverride<AcModuleKey>(AC_MODULE_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!module) return true;

    const level = READ_METHODS.has(request.method) ? GrantLevel.READ : GrantLevel.WRITE;
    const access = this.moduleRef.get(AcAccessService, { strict: false });
    if (await access.allows(user, module, level)) return true;

    const label = MODULE_LABELS[module];
    throw new ForbiddenException({
      code: "AC_MODULE_FORBIDDEN",
      message:
        level === GrantLevel.WRITE && levelCovers(user.acLevels[module], GrantLevel.READ)
          ? `Tu peux consulter le module ${label} mais pas le modifier. Demande au président ou au trésorier de ton organisation.`
          : `Tu n'as pas accès au module ${label}. Demande au président ou au trésorier de ton organisation.`,
    });
  }
}
