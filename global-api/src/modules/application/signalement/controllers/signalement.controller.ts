import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Query } from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import { RequireGrant } from "@common/auth/decorators/grant.decorator";
import { AllowGroups } from "@common/auth/decorators/groups.decorator";
import { CurrentUser } from "@common/auth/decorators/current-user.decorator";
import { AuthGroup, GrantLevel, type AuthenticatedUser } from "@common/auth/types";
import { Audit } from "@common/audit/audit.decorator";
import { SignalementService } from "../services/signalement.service";
import { ProblemReportQueryDto, UpdateProblemReportDto } from "../dto/problem-report.dto";

/**
 * Dashboard triage of student signalements (problem reports). Gated by the
 * "application" module grant (BDI bypasses; BDE staff need the grant assigned).
 * Read to view, write to change status / add notes.
 *
 * The class-level @AllowGroups is load-bearing, not decoration. GroupsGuard
 * fails OPEN when no group metadata is present, so with @RequireGrant as the
 * only gate this controller was reachable by ANY non-student group holding the
 * `application` grant — including an A&C service account, which the feed
 * requires to hold exactly that grant. This is BDE-internal data with no org
 * dimension: every student's free-text report joined to their real name,
 * school email and BDE email, plus the ability to close reports and overwrite
 * the BDE's handling notes. Every sibling `application`-grant controller
 * already carries a group gate; this one was missed.
 */
@ApiTags("application")
@ApiBearerAuth()
@Controller("application/signalements")
@AllowGroups(AuthGroup.BDI, AuthGroup.BDE_STAFF)
export class SignalementController {
  constructor(private readonly signalement: SignalementService) {}

  @Get()
  @RequireGrant("application", GrantLevel.READ)
  @ApiOperation({ summary: "List student signalements (with submitter contact info)" })
  list(@Query() query: ProblemReportQueryDto) {
    return this.signalement.list(query);
  }

  @Get(":id")
  @RequireGrant("application", GrantLevel.READ)
  findOne(@Param("id", ParseUUIDPipe) id: string) {
    return this.signalement.findById(id);
  }

  @Patch(":id")
  @RequireGrant("application", GrantLevel.WRITE)
  @Audit({ entityType: "problem_report", idFrom: "param" })
  update(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() dto: UpdateProblemReportDto,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.signalement.update(id, dto, actor.sub);
  }
}
