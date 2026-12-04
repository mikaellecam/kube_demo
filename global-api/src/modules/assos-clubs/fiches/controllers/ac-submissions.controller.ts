import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query } from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import { AllowGroups } from "@common/auth/decorators/groups.decorator";
import { RequireGrant } from "@common/auth/decorators/grant.decorator";
import { CurrentUser } from "@common/auth/decorators/current-user.decorator";
import { AuthGroup, GrantLevel, type AuthenticatedUser } from "@common/auth/types";
import { Audit } from "@common/audit/audit.decorator";
import { AppSubmissionsService } from "@modules/application/content/services/app-submissions.service";
import {
  RejectSubmissionDto,
  SubmissionQueryDto,
} from "@modules/application/content/dto/app-submission.dto";

/**
 * The BDE's review queue for what the clubs submit. Same pipeline as before,
 * moved off the `application` grant onto `assos-clubs`: reviewing a club's fiche
 * is A&C work, not general app-content work.
 *
 * `app_submissions` stays owned by modules/application/content — this only calls
 * its service. The pipeline is generic over `kind`, so a future non-A&C content
 * type would get its own controller under whichever module owns it rather than
 * being bolted on here.
 */
@ApiTags("assos-clubs")
@ApiBearerAuth()
@Controller("assos-clubs/submissions")
@AllowGroups(AuthGroup.BDI, AuthGroup.BDE_STAFF)
export class AcSubmissionsController {
  constructor(private readonly submissions: AppSubmissionsService) {}

  @Get()
  @RequireGrant("assos-clubs", GrantLevel.READ)
  @ApiOperation({ summary: "List submissions (review queue); filter by kind/status/org" })
  list(@Query() query: SubmissionQueryDto, @CurrentUser() user: AuthenticatedUser) {
    return this.submissions.list(query, user);
  }

  @Get(":id")
  @RequireGrant("assos-clubs", GrantLevel.READ)
  @ApiOperation({ summary: "Get one submission by id" })
  findOne(@Param("id", ParseUUIDPipe) id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.submissions.findById(id, user);
  }

  @Post(":id/approve")
  @RequireGrant("assos-clubs", GrantLevel.WRITE)
  @Audit({ entityType: "app_submission", idFrom: "param" })
  @ApiOperation({ summary: "Approve a pending submission, it becomes the live content" })
  approve(@Param("id", ParseUUIDPipe) id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.submissions.approve(id, user);
  }

  @Post(":id/reject")
  @RequireGrant("assos-clubs", GrantLevel.WRITE)
  @Audit({ entityType: "app_submission", action: "UPDATE", idFrom: "param" })
  @ApiOperation({ summary: "Reject a pending submission with a reason" })
  reject(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() dto: RejectSubmissionDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.submissions.reject(id, user, dto.reason);
  }
}
