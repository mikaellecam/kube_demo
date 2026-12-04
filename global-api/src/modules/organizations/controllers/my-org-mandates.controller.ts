import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import { AllowGroups } from "@common/auth/decorators/groups.decorator";
import { AllowWhileCharterBlocked } from "@common/auth/decorators/allow-while-charter-blocked.decorator";
import { CurrentUser } from "@common/auth/decorators/current-user.decorator";
import { AuthGroup, effectiveOrgId, type AuthenticatedUser } from "@common/auth/types";
import { Audit } from "@common/audit/audit.decorator";
import {
  resolveMutationScope,
  resolveTargetOrg,
} from "@modules/rosters/controllers/rosters.controller";
import { AcMandatesService } from "../services/ac-mandates.service";
import { AcAccessService } from "@modules/ac-access/services/ac-access.service";
import { AcMandateQueryDto, CreateAcMandateDto, UpdateAcMandateDto } from "../dto/ac-mandate.dto";
import { AcModule } from "@common/auth/decorators/ac-module.decorator";

/**
 * An A&C recording its own terms of office: the year, the handover, the president.
 *
 * A&C surface, so no `@RequireGrant`: the org is taken from the session and an
 * A&C bypasses GrantGuard by design. `resolveTargetOrg` is imported rather than
 * reimplemented, and its branch order (full access before AC_ACCOUNT) is what
 * lets a BDI acting as an org fall through to that org's own hard scoping.
 *
 * Every route here is exempt from the charter write block. Re-signing a lapsed
 * charter requires naming the president who signs it, and that president is
 * recorded here, so gating these routes would make the block a deadlock whose
 * only exit is behind the block itself.
 */
@ApiTags("organizations / my-org")
@ApiBearerAuth()
@Controller("my-org/mandates")
@AllowGroups(AuthGroup.BDI, AuthGroup.AC_ACCOUNT)
@AcModule("organisation")
export class MyOrgMandatesController {
  constructor(
    private readonly mandates: AcMandatesService,
    private readonly access: AcAccessService,
  ) {}

  @Get()
  @ApiOperation({ summary: "List this organization's terms of office" })
  list(@Query() query: AcMandateQueryDto, @CurrentUser() user: AuthenticatedUser) {
    return this.mandates.list(resolveTargetOrg(user, query.orgId));
  }

  @Get("current")
  @ApiOperation({ summary: "The term currently in force, if any" })
  current(@Query() query: AcMandateQueryDto, @CurrentUser() user: AuthenticatedUser) {
    return this.mandates.currentFor(resolveTargetOrg(user, query.orgId));
  }

  @Post()
  @AllowWhileCharterBlocked()
  @Audit({ entityType: "ac_mandate" })
  @ApiOperation({ summary: "Record a term of office" })
  async create(
    @Body() dto: CreateAcMandateDto,
    @Query() query: AcMandateQueryDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const orgId = resolveTargetOrg(user, query.orgId);
    await this.access.assertManager(user, orgId);
    return this.mandates.create(orgId, dto, user.sub);
  }

  @Patch(":id")
  @AllowWhileCharterBlocked()
  @Audit({ entityType: "ac_mandate", action: "UPDATE", idFrom: "param" })
  @ApiOperation({ summary: "Amend a term of office, including recording the handover" })
  async update(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() dto: UpdateAcMandateDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    await this.assertOfficers(user);
    return this.mandates.update(id, dto, resolveMutationScope(user), user.sub);
  }

  @Delete(":id")
  @AllowWhileCharterBlocked()
  @Audit({ entityType: "ac_mandate", action: "DELETE", idFrom: "param" })
  @ApiOperation({ summary: "Archive a term of office" })
  async archive(@Param("id", ParseUUIDPipe) id: string, @CurrentUser() user: AuthenticatedUser) {
    await this.assertOfficers(user);
    return this.mandates.archive(id, resolveMutationScope(user));
  }

  /**
   * Terms name the président and trésorier, who alone manage dashboard access
   * (modules/ac-access). So every write here is officers-only for a person
   * acting for the org, archiving included: dropping the current term would put
   * the org back in bootstrap mode, where anyone with access may manage.
   */
  private async assertOfficers(user: AuthenticatedUser): Promise<void> {
    const orgId = effectiveOrgId(user);
    if (orgId) await this.access.assertManager(user, orgId);
  }
}
