import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import { CurrentUser } from "@common/auth/decorators/current-user.decorator";
import { AllowGroups } from "@common/auth/decorators/groups.decorator";
import { AllowWhileCharterBlocked } from "@common/auth/decorators/allow-while-charter-blocked.decorator";
import {
  AuthGroup,
  effectiveOrgId,
  hasFullAccess,
  type AuthenticatedUser,
} from "@common/auth/types";
import { Audit } from "@common/audit/audit.decorator";
import { RostersService } from "../services/rosters.service";
import {
  CreateOrgMemberDto,
  DuplicateMandateDto,
  RosterQueryDto,
  UpdateOrgMemberDto,
} from "../dto/roster.dto";
import { AcModule } from "@common/auth/decorators/ac-module.decorator";

/**
 * Resolve which organization the request applies to.
 * - A non-impersonating BDI must target an org via ?orgId=
 * - A BDI impersonating an A&C is resolved AS that A&C (group AC_ACCOUNT), so
 *   they fall into the A&C branch and are scoped to that org
 * - A&C accounts are always scoped to their own user.orgId
 */
export function resolveTargetOrg(
  user: AuthenticatedUser,
  requestedOrgId: string | undefined,
): string {
  const effective = effectiveOrgId(user);
  // The bureau full-access tier takes this branch too: it is BDE_STAFF with no
  // bound org, so `effective` is null and it must name the org with ?orgId=,
  // exactly like a non-impersonating BDI. Kept AHEAD of the AC_ACCOUNT branch so
  // an impersonated A&C still falls through to its own hard scoping.
  if (hasFullAccess(user)) {
    if (effective) return effective;
    if (!requestedOrgId) {
      throw new BadRequestException("BDI must pass ?orgId=…");
    }
    return requestedOrgId;
  }
  if (user.group === AuthGroup.AC_ACCOUNT) {
    if (!effective) {
      throw new ForbiddenException("Your service account has no orgId bound");
    }
    if (requestedOrgId && requestedOrgId !== effective) {
      throw new ForbiddenException("A&C accounts can only access their own org");
    }
    return effective;
  }
  throw new ForbiddenException("L'accès à l'effectif est réservé aux comptes BDI et A&C");
}

/**
 * Scope for by-id mutations (PATCH/DELETE): BDI is unscoped; an A&C account
 * is hard-scoped to its own org and MUST have one bound — never fall through
 * to "unscoped" on a missing orgId.
 */
export function resolveMutationScope(user: AuthenticatedUser): string | undefined {
  if (hasFullAccess(user)) {
    return undefined;
  }
  if (user.group === AuthGroup.AC_ACCOUNT) {
    if (!user.orgId) {
      throw new ForbiddenException("Your service account has no orgId bound");
    }
    return user.orgId;
  }
  throw new ForbiddenException("L'accès à l'effectif est réservé aux comptes BDI et A&C");
}

@ApiTags("rosters")
@ApiBearerAuth()
@Controller("rosters")
@AllowGroups(AuthGroup.BDI, AuthGroup.AC_ACCOUNT)
@AcModule("organisation")
export class RostersController {
  constructor(private readonly rosters: RostersService) {}

  @Get()
  @ApiOperation({ summary: "List members for the current user's org (A&C) or ?orgId= (BDI)" })
  list(@Query() query: RosterQueryDto, @CurrentUser() user: AuthenticatedUser) {
    const orgId = resolveTargetOrg(user, query.orgId);
    return this.rosters.list(orgId, query.mandateYear, query.bdeMandateYear);
  }

  @Post()
  @AllowWhileCharterBlocked()
  @Audit({ entityType: "org_member" })
  create(
    @Query("orgId") orgIdQuery: string | undefined,
    @Body() dto: CreateOrgMemberDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const orgId = resolveTargetOrg(user, orgIdQuery);
    return this.rosters.create(orgId, dto, user.sub);
  }

  @Patch(":id")
  @AllowWhileCharterBlocked()
  @Audit({ entityType: "org_member", idFrom: "param" })
  update(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() dto: UpdateOrgMemberDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.rosters.update(id, dto, resolveMutationScope(user));
  }

  @Delete(":id")
  @AllowWhileCharterBlocked()
  @HttpCode(204)
  @Audit({ entityType: "org_member", action: "DELETE", idFrom: "param" })
  async archive(@Param("id", ParseUUIDPipe) id: string, @CurrentUser() user: AuthenticatedUser) {
    await this.rosters.archive(id, resolveMutationScope(user), user.sub);
  }

  @Post("duplicate")
  @AllowWhileCharterBlocked()
  // Bulk mandate duplication — many rows, no single entity id.
  @Audit({ entityType: "org_member", action: "CREATE", singleton: true })
  duplicate(
    @Query("orgId") orgIdQuery: string | undefined,
    @Body() dto: DuplicateMandateDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const orgId = resolveTargetOrg(user, orgIdQuery);
    return this.rosters.duplicateMandate(orgId, dto, user.sub);
  }
}
