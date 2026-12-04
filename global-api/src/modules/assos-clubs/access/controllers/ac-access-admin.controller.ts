import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Post } from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import { AllowGroups } from "@common/auth/decorators/groups.decorator";
import { RequireGrant } from "@common/auth/decorators/grant.decorator";
import { CurrentUser } from "@common/auth/decorators/current-user.decorator";
import { AuthGroup, GrantLevel, type AuthenticatedUser } from "@common/auth/types";
import { Audit } from "@common/audit/audit.decorator";
import { AcAccessService } from "@modules/ac-access/services/ac-access.service";
import { GrantAcAccessDto, toLevels } from "@modules/ac-access/dto/ac-access.dto";

/**
 * The pôle A&C's side of per-person access: see who can act for an org, name
 * its président (the bootstrap and the repair path), give access to a member
 * of its Effectif, and revoke.
 *
 * BDE-only by group, then the `assos-clubs` grant, like every controller in
 * this module. Kept apart from MyOrgAccessController (audience split), so the
 * A&C-facing controller never has to admit BDE staff or read `?orgId=`.
 */
@ApiTags("assos-clubs")
@ApiBearerAuth()
@Controller("assos-clubs/orgs/:orgId/access")
@AllowGroups(AuthGroup.BDI, AuthGroup.BDE_STAFF)
export class AcAccessAdminController {
  constructor(private readonly access: AcAccessService) {}

  @Get()
  @RequireGrant("assos-clubs", GrantLevel.READ)
  @ApiOperation({ summary: "Who can act for this organization" })
  list(@Param("orgId", ParseUUIDPipe) orgId: string) {
    return this.access.listForOrg(orgId);
  }

  @Post()
  @RequireGrant("assos-clubs", GrantLevel.WRITE)
  @Audit({ entityType: "ac_access" })
  @ApiOperation({ summary: "Give a person dashboard access, with the levels picked per module" })
  grant(
    @Param("orgId", ParseUUIDPipe) orgId: string,
    @Body() dto: GrantAcAccessDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    // Missing levels are none, as on the A&C side: nothing is pre-selected.
    return this.access.grant(orgId, dto.studentId, user.sub, "BDE", toLevels(dto));
  }

  @Post("president")
  @RequireGrant("assos-clubs", GrantLevel.WRITE)
  @Audit({ entityType: "ac_access" })
  @ApiOperation({
    summary: "Name the président: access, treasury, the term, the chart seat, and a mail",
  })
  addPresident(
    @Param("orgId", ParseUUIDPipe) orgId: string,
    @Body() dto: GrantAcAccessDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.access.addPresident(orgId, dto.studentId, user.sub);
  }

  @Delete(":studentId")
  @RequireGrant("assos-clubs", GrantLevel.WRITE)
  @Audit({ entityType: "ac_access", action: "DELETE", idFrom: "param", paramName: "studentId" })
  @ApiOperation({ summary: "Take a person's dashboard access away" })
  revoke(
    @Param("orgId", ParseUUIDPipe) orgId: string,
    @Param("studentId", ParseUUIDPipe) studentId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.access.revoke(orgId, studentId, user.sub, { keepOne: false });
  }
}
