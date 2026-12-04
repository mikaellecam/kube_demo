import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query } from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import { AllowGroups } from "@common/auth/decorators/groups.decorator";
import { RequireGrant } from "@common/auth/decorators/grant.decorator";
import { CurrentUser } from "@common/auth/decorators/current-user.decorator";
import { AuthGroup, GrantLevel, type AuthenticatedUser } from "@common/auth/types";
import { Audit } from "@common/audit/audit.decorator";
import { FeedService } from "../services/feed.service";
import { FeedModerationQueryDto, RejectFeedPostDto } from "../dto/feed-post.dto";

/**
 * BDE moderation queue for the news feed — the human gate before an A&C post is
 * visible to students, plus pinning. Gated by the `application` grant (shared
 * with the A&C fiche + info-content BDE surfaces): READ to view, WRITE to
 * approve/reject/pin (BDI bypasses).
 */
@ApiTags("feed")
@ApiBearerAuth()
@Controller("feed/moderation")
@AllowGroups(AuthGroup.BDI, AuthGroup.BDE_STAFF)
export class FeedModerationController {
  constructor(private readonly feed: FeedService) {}

  @Get()
  @RequireGrant("application", GrantLevel.READ)
  @ApiOperation({ summary: "List posts for moderation; filter by status" })
  list(@Query() query: FeedModerationQueryDto) {
    return this.feed.listForModeration(query);
  }

  @Get(":id")
  @RequireGrant("application", GrantLevel.READ)
  @ApiOperation({ summary: "Get one post for moderation" })
  findOne(@Param("id", ParseUUIDPipe) id: string) {
    return this.feed.findForModeration(id);
  }

  @Post(":id/approve")
  @RequireGrant("application", GrantLevel.WRITE)
  @Audit({ entityType: "feed_post", action: "UPDATE", idFrom: "param" })
  @ApiOperation({ summary: "Approve a pending post — it becomes visible to students" })
  approve(@Param("id", ParseUUIDPipe) id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.feed.approve(id, user);
  }

  @Post(":id/reject")
  @RequireGrant("application", GrantLevel.WRITE)
  @Audit({ entityType: "feed_post", action: "UPDATE", idFrom: "param" })
  @ApiOperation({ summary: "Reject a pending post with a reason" })
  reject(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() dto: RejectFeedPostDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.feed.reject(id, user, dto.reason);
  }

  @Post(":id/pin")
  @RequireGrant("application", GrantLevel.WRITE)
  @Audit({ entityType: "feed_post", action: "UPDATE", idFrom: "param" })
  @ApiOperation({ summary: "Pin a post to the top of the timeline" })
  pin(@Param("id", ParseUUIDPipe) id: string) {
    return this.feed.pin(id);
  }

  @Post(":id/unpin")
  @RequireGrant("application", GrantLevel.WRITE)
  @Audit({ entityType: "feed_post", action: "UPDATE", idFrom: "param" })
  @ApiOperation({ summary: "Unpin a post" })
  unpin(@Param("id", ParseUUIDPipe) id: string) {
    return this.feed.unpin(id);
  }
}
