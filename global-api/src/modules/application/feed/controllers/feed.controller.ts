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
  UploadedFile,
  UseInterceptors,
} from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import { IMAGE_UPLOAD_LIMITS } from "@common/files/upload-limits";
import { ApiBearerAuth, ApiConsumes, ApiOperation, ApiTags } from "@nestjs/swagger";
import { AllowGroups } from "@common/auth/decorators/groups.decorator";
import { AllowWhileCharterBlocked } from "@common/auth/decorators/allow-while-charter-blocked.decorator";
import { CurrentUser } from "@common/auth/decorators/current-user.decorator";
import { AuthGroup, GrantLevel, type AuthenticatedUser } from "@common/auth/types";
import { RequireGrant } from "@common/auth/decorators/grant.decorator";
import { Audit } from "@common/audit/audit.decorator";
import { FeedService } from "../services/feed.service";
import { CreateFeedPostDto, FeedQueryDto, UpdateFeedPostDto } from "../dto/feed-post.dto";
import { ThrottleUpload } from "@common/throttler/throttling";
import { AcModule } from "@common/auth/decorators/ac-module.decorator";

/**
 * Author surface for the "Actus" news feed. An A&C authors a DRAFT and publishes
 * it itself (no BDE validation since GENERAL-110); BDE/BDI staff publish
 * immediately. The moderation controller keeps pinning and any pre-GENERAL-110
 * pending row.
 *
 * The `application` grant gates BDE STAFF (reads READ, mutations WRITE). It was
 * group-only, on the assumption that ownership was enforced in the service — but
 * `requireOwn` only scopes AC_ACCOUNT, so any BDE_STAFF account with zero grants
 * could edit or delete ANY org's post, including published ones.
 *
 * An A&C is gated by GROUP instead: it holds no grants by design and bypasses the
 * GrantGuard (see `grant.guard.ts`), and `requireOwn` pins it to its own org. The
 * moderation split is unaffected either way, since `FeedService.create` branches on
 * the group before it looks at any grant: an A&C always authors a DRAFT, only
 * BDE/BDI publish on create.
 */
@ApiTags("feed")
@ApiBearerAuth()
@Controller("feed")
@AllowGroups(AuthGroup.BDI, AuthGroup.BDE_STAFF, AuthGroup.AC_ACCOUNT)
@AcModule("application")
export class FeedController {
  constructor(private readonly feed: FeedService) {}

  // ── Fixed segments first (route-ordering rule) ─────────────────────────────

  @Get("mine")
  @RequireGrant("application", GrantLevel.READ)
  @ApiOperation({
    summary: "List the posts I authored (AC: own org; staff: all or by authorOrgId)",
  })
  listMine(@Query() query: FeedQueryDto, @CurrentUser() user: AuthenticatedUser) {
    return this.feed.listMine(query, user);
  }

  @Get("mine/:id")
  @RequireGrant("application", GrantLevel.READ)
  @ApiOperation({ summary: "Get one of my posts" })
  findOwn(@Param("id", ParseUUIDPipe) id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.feed.findOwn(id, user);
  }

  @Post()
  @RequireGrant("application", GrantLevel.WRITE)
  @Audit({ entityType: "feed_post" })
  @ApiOperation({ summary: "Create a post (A&C: DRAFT; BDE/BDI: published immediately)" })
  create(@Body() dto: CreateFeedPostDto, @CurrentUser() user: AuthenticatedUser) {
    return this.feed.create(dto, user);
  }

  @Post("image")
  @ThrottleUpload()
  @RequireGrant("application", GrantLevel.WRITE)
  @UseInterceptors(FileInterceptor("file", { limits: IMAGE_UPLOAD_LIMITS }))
  @ApiConsumes("multipart/form-data")
  @ApiOperation({ summary: "Upload a cover image; returns its URL" })
  uploadImage(@UploadedFile() file: Express.Multer.File) {
    return this.feed.uploadImage(file);
  }

  // ── Parameterized routes ───────────────────────────────────────────────────

  @Patch(":id")
  @RequireGrant("application", GrantLevel.WRITE)
  @Audit({ entityType: "feed_post", idFrom: "param" })
  @ApiOperation({ summary: "Edit a post, at any status since GENERAL-110" })
  update(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() dto: UpdateFeedPostDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.feed.update(id, dto, user);
  }

  @Post(":id/submit")
  @RequireGrant("application", GrantLevel.WRITE)
  @Audit({ entityType: "feed_post", action: "UPDATE", idFrom: "param" })
  @ApiOperation({ summary: "Publish a post (no BDE validation since GENERAL-110)" })
  submit(@Param("id", ParseUUIDPipe) id: string, @CurrentUser() user: AuthenticatedUser) {
    // GENERAL-110: was `this.feed.submit` (→ PENDING, BDE queue). Swap back to restore review.
    return this.feed.publish(id, user);
  }

  @Post(":id/withdraw")
  @AllowWhileCharterBlocked()
  @RequireGrant("application", GrantLevel.WRITE)
  @Audit({ entityType: "feed_post", action: "UPDATE", idFrom: "param" })
  @ApiOperation({ summary: "Withdraw a pending post back to draft" })
  withdraw(@Param("id", ParseUUIDPipe) id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.feed.withdraw(id, user);
  }

  @Delete(":id")
  @AllowWhileCharterBlocked()
  @RequireGrant("application", GrantLevel.WRITE)
  @HttpCode(204)
  @Audit({ entityType: "feed_post", action: "DELETE", idFrom: "param" })
  @ApiOperation({ summary: "Soft-delete a post (author takedown)" })
  async archive(@Param("id", ParseUUIDPipe) id: string, @CurrentUser() user: AuthenticatedUser) {
    await this.feed.archive(id, user);
  }
}
