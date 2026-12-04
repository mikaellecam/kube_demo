import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
} from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import { CurrentUser } from "@common/auth/decorators/current-user.decorator";
import { AllowGroups } from "@common/auth/decorators/groups.decorator";
import { AllowWhileCharterBlocked } from "@common/auth/decorators/allow-while-charter-blocked.decorator";
import { AuthGroup, effectiveOrgId, type AuthenticatedUser } from "@common/auth/types";
import { Audit } from "@common/audit/audit.decorator";
import { AcAccessService } from "../services/ac-access.service";
import { AcLevelsDto, GrantAcAccessDto, toLevels } from "../dto/ac-access.dto";
import { AcModule } from "@common/auth/decorators/ac-module.decorator";

/**
 * The A&C's own "who can use the dashboard for us" list, on the Effectif page.
 *
 * AC_ACCOUNT only and no grant, like every A&C-facing controller: the org comes
 * from the session, never from the request. A BDI reaches it by impersonating.
 * The BDE side is a separate controller in modules/assos-clubs.
 *
 * Writes are officers-only (`assertManager`) and survive the charter block, since
 * adding the person who will sign the charter may be exactly what is needed.
 */
@ApiTags("ac-access")
@ApiBearerAuth()
@Controller("my-org/access")
@AllowGroups(AuthGroup.AC_ACCOUNT)
@AcModule("organisation")
export class MyOrgAccessController {
  constructor(private readonly access: AcAccessService) {}

  @Get()
  @ApiOperation({ summary: "Who can act for this organization on the dashboard" })
  list(@CurrentUser() user: AuthenticatedUser) {
    return this.access.listForOrg(this.orgOf(user), user);
  }

  @Post()
  @AllowWhileCharterBlocked()
  @Audit({ entityType: "ac_access" })
  @ApiOperation({ summary: "Give a roster member dashboard access (officers only)" })
  async grant(@Body() dto: GrantAcAccessDto, @CurrentUser() user: AuthenticatedUser) {
    const orgId = this.orgOf(user);
    await this.access.assertManager(user, orgId);
    return this.access.grant(orgId, dto.studentId, user.sub, "ORG", toLevels(dto));
  }

  /**
   * No `@AllowWhileCharterBlocked`: widening what somebody may do, the money
   * included, is not on the path out of a charter block, unlike adding the
   * person who will sign it.
   */
  @Patch(":studentId/levels")
  @Audit({ entityType: "ac_access", action: "UPDATE", idFrom: "param", paramName: "studentId" })
  @ApiOperation({ summary: "Set what a member may do per module (officers only)" })
  async setLevels(
    @Param("studentId", ParseUUIDPipe) studentId: string,
    @Body() dto: AcLevelsDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const orgId = this.orgOf(user);
    await this.access.assertManager(user, orgId);
    return this.access.setLevels(orgId, studentId, toLevels(dto));
  }

  @Delete(":studentId")
  @AllowWhileCharterBlocked()
  @Audit({ entityType: "ac_access", action: "DELETE", idFrom: "param", paramName: "studentId" })
  @ApiOperation({ summary: "Take someone's dashboard access away (officers only)" })
  async revoke(
    @Param("studentId", ParseUUIDPipe) studentId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const orgId = this.orgOf(user);
    await this.access.assertManager(user, orgId);
    return this.access.revoke(orgId, studentId, user.sub, { keepOne: true });
  }

  private orgOf(user: AuthenticatedUser): string {
    const orgId = effectiveOrgId(user);
    if (!orgId) throw new ForbiddenException("Aucune organisation n'est rattachée à ce compte.");
    return orgId;
  }
}
