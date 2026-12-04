import { Controller, Get, Query } from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import { AllowGroups } from "@common/auth/decorators/groups.decorator";
import { CurrentUser } from "@common/auth/decorators/current-user.decorator";
import { AuthGroup, type AuthenticatedUser } from "@common/auth/types";
import { resolveTargetOrg } from "@modules/rosters/controllers/rosters.controller";
import { AcTimelineService } from "../services/ac-timeline.service";
import { TimelineQueryDto } from "../dto/timeline.dto";
import { AcModule } from "@common/auth/decorators/ac-module.decorator";

/**
 * An organization's own meetings and events on one spine.
 *
 * Read-only, and internal to the org: the meeting half is never published to
 * students and never reaches the BDE, so there is no `assos-clubs` counterpart
 * to this controller and there must not be one.
 */
@ApiTags("ac-timeline / my-org")
@ApiBearerAuth()
@Controller("my-org/timeline")
@AllowGroups(AuthGroup.BDI, AuthGroup.AC_ACCOUNT)
@AcModule("organisation")
export class MyOrgTimelineController {
  constructor(private readonly timeline: AcTimelineService) {}

  @Get()
  @ApiOperation({ summary: "Meetings and events of this organization, in time order" })
  list(@Query() query: TimelineQueryDto, @CurrentUser() user: AuthenticatedUser) {
    return this.timeline.list(resolveTargetOrg(user, query.orgId), query, user);
  }
}
