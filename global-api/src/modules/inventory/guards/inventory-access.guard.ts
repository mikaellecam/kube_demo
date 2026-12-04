import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from "@nestjs/common";
import type { Request } from "express";
import { GrantLevel, type AuthenticatedUser } from "@common/auth/types";
import { READ_METHODS } from "@common/auth/guards/charter-write-block.guard";
import { InventoryAccessService } from "../services/inventory-access.service";

/**
 * Class-level gate on every inventory controller: a read needs BDE membership,
 * anything else the `inventory` WRITE grant, both resolved from the person by
 * InventoryAccessService. Keyed on the verb, like AcModuleGuard, so a new route
 * cannot be added without a gate. Never `@RequireGrant` here: it reads the
 * login's own grants and would refuse every phone.
 */
@Injectable()
export class InventoryAccessGuard implements CanActivate {
  constructor(private readonly access: InventoryAccessService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<Request & { user?: AuthenticatedUser }>();
    if (!request.user) throw new UnauthorizedException();
    const level = READ_METHODS.has(request.method) ? GrantLevel.READ : GrantLevel.WRITE;
    await this.access.assert(request.user, level);
    return true;
  }
}
