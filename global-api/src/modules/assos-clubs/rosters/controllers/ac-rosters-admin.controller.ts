import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import { AllowGroups } from "@common/auth/decorators/groups.decorator";
import { RequireGrant } from "@common/auth/decorators/grant.decorator";
import { CurrentUser } from "@common/auth/decorators/current-user.decorator";
import { AuthGroup, GrantLevel, type AuthenticatedUser } from "@common/auth/types";
import { Audit } from "@common/audit/audit.decorator";
import { RostersService } from "@modules/rosters/services/rosters.service";
import {
  CreateOrgMemberDto,
  DuplicateMandateDto,
  UpdateOrgMemberDto,
} from "@modules/rosters/dto/roster.dto";
import { AcMemberRolesService } from "@modules/ac-structure/services/ac-member-roles.service";
import { AcMandateYearsService } from "@modules/ac-structure/services/ac-mandate-years.service";
import { AcAlumniService } from "@modules/ac-structure/services/ac-alumni.service";
import { AcRosterAdminQueryDto, AcRosterOrgQueryDto } from "../dto/ac-roster-admin.dto";

/**
 * BDE-side roster administration across every club, the counterpart of
 * /api/rosters (which is the club's own surface and stays exactly as it was).
 *
 * The audience split is deliberate. Widening /api/rosters to admit BDE staff
 * would have meant adding a @RequireGrant to a controller that must keep
 * AC_ACCOUNT in @AllowGroups — a no-op for A&C accounts, since they bypass
 * GrantGuard, while pushing all five of its routes into the reachability
 * inventory in grant-coverage.spec.ts and blunting that tripwire.
 *
 * Every route takes a required `?orgId=`, threaded into the service as the
 * mutation scope. That makes the pôle STRICTER than BDI is on /api/rosters,
 * where by-id mutations pass `undefined` and run unscoped: here a mistyped
 * membership id belonging to another club is refused by the service rather than
 * silently edited.
 */
@ApiTags("assos-clubs")
@ApiBearerAuth()
@Controller("assos-clubs/rosters")
@AllowGroups(AuthGroup.BDI, AuthGroup.BDE_STAFF)
export class AcRostersAdminController {
  constructor(
    private readonly rosters: RostersService,
    private readonly memberRoles: AcMemberRolesService,
    private readonly mandateYears: AcMandateYearsService,
    private readonly alumni: AcAlumniService,
  ) {}

  @Get()
  @RequireGrant("assos-clubs", GrantLevel.READ)
  @ApiOperation({ summary: "List one club's members, with their cotisation status" })
  list(@Query() query: AcRosterAdminQueryDto) {
    return this.rosters.list(query.orgId, query.mandateYear, query.bdeMandateYear);
  }

  // Read-only windows on the club's own structure. The BDE looks at an
  // organigramme; it never edits one, so there is no admin counterpart to the
  // assignment or passation routes and this controller keeps its READ/WRITE
  // split exactly as it was. The chart carries the role and pôle catalogue with
  // it, so there is no separate structure endpoint on this side.
  @Get("chart")
  @RequireGrant("assos-clubs", GrantLevel.READ)
  @ApiOperation({ summary: "One club's org chart for a mandate" })
  chart(@Query() query: AcRosterAdminQueryDto) {
    return this.memberRoles.chart(query.orgId, query.mandateYear);
  }

  @Get("mandate-years")
  @RequireGrant("assos-clubs", GrantLevel.READ)
  @ApiOperation({ summary: "Years to offer in the club's mandate selector" })
  listMandateYears(@Query() query: AcRosterOrgQueryDto) {
    return this.mandateYears.list(query.orgId);
  }

  // READ, like the rest of the window. The pôle sees who has left a club, which
  // is what makes an effectif that shrank between two mandates readable; it
  // never records a departure, because deciding somebody has left is the club's
  // own call and there is no admin counterpart to POST /my-org/alumni.
  @Get("alumni")
  @RequireGrant("assos-clubs", GrantLevel.READ)
  @ApiOperation({ summary: "One club's former members" })
  listAlumni(@Query() query: AcRosterOrgQueryDto) {
    return this.alumni.list(query.orgId);
  }

  @Post()
  @RequireGrant("assos-clubs", GrantLevel.WRITE)
  @Audit({ entityType: "org_member" })
  @ApiOperation({ summary: "Add a member to a club, on its behalf" })
  create(
    @Query() query: AcRosterOrgQueryDto,
    @Body() dto: CreateOrgMemberDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.rosters.create(query.orgId, dto, user.sub);
  }

  // Fixed segment declared before the parameterised routes.
  @Post("duplicate")
  @RequireGrant("assos-clubs", GrantLevel.WRITE)
  @Audit({ entityType: "org_member", action: "CREATE", singleton: true })
  @ApiOperation({ summary: "Copy a club's roster into the next mandate" })
  duplicate(
    @Query() query: AcRosterOrgQueryDto,
    @Body() dto: DuplicateMandateDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.rosters.duplicateMandate(query.orgId, dto, user.sub);
  }

  @Patch(":id")
  @RequireGrant("assos-clubs", GrantLevel.WRITE)
  @Audit({ entityType: "org_member", idFrom: "param" })
  @ApiOperation({ summary: "Update a member's role or mandate" })
  update(
    @Param("id", ParseUUIDPipe) id: string,
    @Query() query: AcRosterOrgQueryDto,
    @Body() dto: UpdateOrgMemberDto,
  ) {
    return this.rosters.update(id, dto, query.orgId);
  }

  @Delete(":id")
  @RequireGrant("assos-clubs", GrantLevel.WRITE)
  @HttpCode(204)
  @Audit({ entityType: "org_member", action: "DELETE", idFrom: "param" })
  @ApiOperation({ summary: "Archive a membership" })
  async archive(
    @Param("id", ParseUUIDPipe) id: string,
    @Query() query: AcRosterOrgQueryDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    await this.rosters.archive(id, query.orgId, user.sub);
  }
}
