import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import { CurrentUser } from "@common/auth/decorators/current-user.decorator";
import { AllowGroups } from "@common/auth/decorators/groups.decorator";
import { AllowWhileCharterBlocked } from "@common/auth/decorators/allow-while-charter-blocked.decorator";
import { AuthGroup, type AuthenticatedUser } from "@common/auth/types";
import { Audit } from "@common/audit/audit.decorator";
import { resolveTargetOrg } from "@modules/rosters/controllers/rosters.controller";
import { AcAccessService } from "@modules/ac-access/services/ac-access.service";
import { AcMemberRolesService } from "../services/ac-member-roles.service";
import { AcPassationService } from "../services/ac-passation.service";
import { AcMandateYearsService } from "../services/ac-mandate-years.service";
import { AssignRoleDto, ChartQueryDto, RunPassationDto } from "../dto/ac-structure.dto";
import { AcModule } from "@common/auth/decorators/ac-module.decorator";

/**
 * The org chart, the role assignments on it, and the passation batch.
 *
 * Three routes carry `@AllowWhileCharterBlocked()`, for exactly the reason the
 * four mutating routes on /api/rosters already do: re-signing the charter needs
 * a président, and under this model naming one IS assigning a role. Gating them
 * would make the block a deadlock with no exit. The passation is the event that
 * re-clocks the charter in the first place, so it is exempt on the same ground.
 * Nothing else here is.
 *
 * The passation and président/trésorier changes are officers-only
 * (`AcAccessService.assertManager`): the officers decide who manages dashboard
 * access, so letting any member rewrite them would make that rule decorative.
 */
@ApiTags("my-org")
@ApiBearerAuth()
@Controller("my-org/roster")
@AllowGroups(AuthGroup.BDI, AuthGroup.AC_ACCOUNT)
@AcModule("organisation")
export class MyOrgRosterStructureController {
  constructor(
    private readonly memberRoles: AcMemberRolesService,
    private readonly passation: AcPassationService,
    private readonly mandateYears: AcMandateYearsService,
    private readonly access: AcAccessService,
  ) {}

  // Fixed segments before the parameterised ones (the ParseUUIDPipe 400 trap).
  @Get("chart")
  @ApiOperation({ summary: "The org chart for one mandate, catalogue included" })
  chart(
    @Query() query: ChartQueryDto,
    @Query("orgId") orgIdQuery: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.memberRoles.chart(resolveTargetOrg(user, orgIdQuery), query.mandateYear);
  }

  @Get("mandate-years")
  @ApiOperation({ summary: "Years to offer in the mandate selector" })
  mandateYearOptions(
    @Query("orgId") orgIdQuery: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.mandateYears.list(resolveTargetOrg(user, orgIdQuery));
  }

  @Get("passation")
  @ApiOperation({ summary: "Whether the passation batch is open, and between which years" })
  passationState(
    @Query("orgId") orgIdQuery: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.passation.state(resolveTargetOrg(user, orgIdQuery));
  }

  @Post("passation")
  @AllowWhileCharterBlocked()
  // Bulk: many rows across four tables, no single entity id.
  @Audit({ entityType: "org_member", action: "CREATE", singleton: true })
  @ApiOperation({ summary: "Carry the effectif into the next mandate" })
  async runPassation(
    @Query("orgId") orgIdQuery: string | undefined,
    @Body() dto: RunPassationDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const orgId = resolveTargetOrg(user, orgIdQuery);
    await this.access.assertManager(user, orgId);
    return this.passation.run(orgId, dto, user.sub);
  }

  @Post(":membershipId/roles")
  @AllowWhileCharterBlocked()
  @Audit({ entityType: "ac_member_role" })
  async assign(
    @Param("membershipId", ParseUUIDPipe) membershipId: string,
    @Query("orgId") orgIdQuery: string | undefined,
    @Body() dto: AssignRoleDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const orgId = resolveTargetOrg(user, orgIdQuery);
    if (await this.memberRoles.isOfficerRole(orgId, dto.roleId)) {
      await this.access.assertManager(user, orgId);
    }
    return this.memberRoles.assign(orgId, membershipId, dto, user.sub);
  }

  @Delete(":membershipId/roles/:assignmentId")
  @AllowWhileCharterBlocked()
  @HttpCode(204)
  @Audit({ entityType: "ac_member_role", action: "DELETE" })
  async unassign(
    @Param("membershipId", ParseUUIDPipe) membershipId: string,
    @Param("assignmentId", ParseUUIDPipe) assignmentId: string,
    @Query("orgId") orgIdQuery: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const orgId = resolveTargetOrg(user, orgIdQuery);
    if (await this.memberRoles.isOfficerAssignment(orgId, assignmentId)) {
      await this.access.assertManager(user, orgId);
    }
    await this.memberRoles.unassign(orgId, membershipId, assignmentId);
  }
}
