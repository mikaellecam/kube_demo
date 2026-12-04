import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query } from "@nestjs/common";
import { BadRequestException } from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import { AllowGroups } from "@common/auth/decorators/groups.decorator";
import { RequireGrant } from "@common/auth/decorators/grant.decorator";
import { CurrentUser } from "@common/auth/decorators/current-user.decorator";
import { AuthGroup, GrantLevel, type AuthenticatedUser } from "@common/auth/types";
import { Audit } from "@common/audit/audit.decorator";
import { AcMandatesService } from "@modules/organizations/services/ac-mandates.service";
import {
  AcMandateQueryDto,
  CreateAcMandateDto,
  UpdateAcMandateDto,
} from "@modules/organizations/dto/ac-mandate.dto";

/**
 * Terms of office, from the BDE side.
 *
 * Exists because an association that has fallen behind is exactly the one whose
 * mandate record is stale, and the pôle needs to be able to fix it without
 * asking the association to do it first. `orgId` is required on every route and
 * always named explicitly: BDE staff have no bound organization, so there is no
 * session default to fall back on and nothing here may guess one.
 */
@ApiTags("assos-clubs")
@ApiBearerAuth()
@Controller("assos-clubs/mandates")
@AllowGroups(AuthGroup.BDI, AuthGroup.BDE_STAFF)
export class AcMandatesAdminController {
  constructor(private readonly mandates: AcMandatesService) {}

  @Get()
  @RequireGrant("assos-clubs", GrantLevel.READ)
  @ApiOperation({ summary: "One organization's terms of office" })
  list(@Query() query: AcMandateQueryDto) {
    return this.mandates.list(this.requireOrg(query.orgId));
  }

  @Post()
  @RequireGrant("assos-clubs", GrantLevel.WRITE)
  @Audit({ entityType: "ac_mandate" })
  @ApiOperation({ summary: "Record a term of office for an organization" })
  create(
    @Body() dto: CreateAcMandateDto,
    @Query() query: AcMandateQueryDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.mandates.create(this.requireOrg(query.orgId), dto, user.sub);
  }

  @Patch(":id")
  @RequireGrant("assos-clubs", GrantLevel.WRITE)
  @Audit({ entityType: "ac_mandate", action: "UPDATE", idFrom: "param" })
  @ApiOperation({ summary: "Amend a term of office, including recording the handover" })
  update(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() dto: UpdateAcMandateDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    // Unscoped: this controller is cross-org administration by definition, and
    // the grant is what authorizes it.
    return this.mandates.update(id, dto, undefined, user.sub);
  }

  private requireOrg(orgId: string | undefined): string {
    if (!orgId) {
      throw new BadRequestException("Précise l'organisation avec ?orgId=");
    }
    return orgId;
  }
}
