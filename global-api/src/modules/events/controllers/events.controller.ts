import {
  Body,
  Controller,
  Delete,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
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
import { EventsService } from "../services/events.service";
import { ThrottleUpload } from "@common/throttler/throttling";
import { CreateEventDto, UpdateEventDto } from "../dto/event.dto";
import { AcModule } from "@common/auth/decorators/ac-module.decorator";

/**
 * Organizer surface for events. An A&C/pôle authors an event (DRAFT → submit),
 * the BDE validates it (separate moderation controller), and the owner
 * publishes shotgun results here. Listing events and running the shotgun list
 * (roster, exclusions, swaps, history) live on `EventRosterController`, which a
 * pôle member reaches without this grant.
 *
 * The "events" grant gates BDE STAFF: nothing scopes a staff account to an
 * org, so without it any BDE login holding zero grants could edit or delete any
 * org's event and read its registration roster (student PII). Since GENERAL-161
 * three routes (create, cover upload, edit) skip it so any BDE member can draft
 * from a project; the service enforces that narrower rule instead.
 *
 * For an A&C the gate is the GROUP, mirroring the A&C fiche controller. AC
 * accounts hold no grants by design and bypass the GrantGuard (see
 * `grant.guard.ts`); what bounds them is `resolveOwnerOrg` / `requireOwn` in the
 * service, which pin every read and write to `effectiveOrgId(user)`. A BDI using
 * "agir en tant que" is resolved AS that A&C and takes the same path.
 */
@ApiTags("events")
@ApiBearerAuth()
@Controller("events")
@AllowGroups(AuthGroup.BDI, AuthGroup.BDE_STAFF, AuthGroup.AC_ACCOUNT)
@AcModule("events")
export class EventsController {
  constructor(private readonly events: EventsService) {}

  // ── Fixed segments first (route-ordering rule) ─────────────────────────────

  // GENERAL-161: create, cover upload and edit carry no grant, because every BDE
  // member may draft an app event from a project. The service decides:
  // `mayAuthorAppEvents` (the grant, the bureau, an A&C on its own org) or
  // `canDraftAppEvent` (a project's draft). grant-coverage.spec.ts pins both.
  @Post()
  @Audit({ entityType: "event" })
  @ApiOperation({ summary: "Create an event (starts as a DRAFT)" })
  create(@Body() dto: CreateEventDto, @CurrentUser() user: AuthenticatedUser) {
    return this.events.create(dto, user);
  }

  @Post("image")
  @ThrottleUpload()
  @UseInterceptors(FileInterceptor("file", { limits: IMAGE_UPLOAD_LIMITS }))
  @ApiConsumes("multipart/form-data")
  @ApiOperation({ summary: "Upload an event cover image; returns its URL" })
  uploadImage(@UploadedFile() file: Express.Multer.File) {
    return this.events.uploadImage(file);
  }

  // ── Parameterized routes ───────────────────────────────────────────────────

  @Patch(":id")
  @Audit({ entityType: "event", idFrom: "param" })
  @ApiOperation({ summary: "Edit an event, live or not (no moderation lock since GENERAL-110)" })
  update(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() dto: UpdateEventDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.events.update(id, dto, user);
  }

  @Post(":id/submit")
  @RequireGrant("events", GrantLevel.WRITE)
  @Audit({ entityType: "event", action: "UPDATE", idFrom: "param" })
  @ApiOperation({ summary: "Publish an event (no BDE validation since GENERAL-110)" })
  submit(@Param("id", ParseUUIDPipe) id: string, @CurrentUser() user: AuthenticatedUser) {
    // GENERAL-110: was `this.events.submit` (→ PENDING, BDE queue). Swap back to restore review.
    return this.events.publish(id, user);
  }

  @Post(":id/withdraw")
  @AllowWhileCharterBlocked()
  @RequireGrant("events", GrantLevel.WRITE)
  @Audit({ entityType: "event", action: "UPDATE", idFrom: "param" })
  @ApiOperation({ summary: "Withdraw a pending event back to draft" })
  withdraw(@Param("id", ParseUUIDPipe) id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.events.withdraw(id, user);
  }

  @Post(":id/close-registration")
  @AllowWhileCharterBlocked()
  @RequireGrant("events", GrantLevel.WRITE)
  @Audit({ entityType: "event", action: "UPDATE", idFrom: "param" })
  @ApiOperation({ summary: "Close registration early" })
  closeRegistration(
    @Param("id", ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.events.closeRegistration(id, user);
  }

  @Post(":id/reopen-registration")
  @AllowWhileCharterBlocked()
  @RequireGrant("events", GrantLevel.WRITE)
  @Audit({ entityType: "event", action: "UPDATE", idFrom: "param" })
  @ApiOperation({ summary: "Reopen registration the owner closed" })
  reopenRegistration(
    @Param("id", ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.events.reopenRegistration(id, user);
  }

  @Post(":id/publish-results")
  @AllowWhileCharterBlocked()
  @RequireGrant("events", GrantLevel.WRITE)
  @Audit({ entityType: "event", action: "UPDATE", idFrom: "param" })
  @ApiOperation({ summary: "Publish sealed shotgun results (notifies students)" })
  publishResults(@Param("id", ParseUUIDPipe) id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.events.publishResults(id, user);
  }

  @Delete(":id")
  @AllowWhileCharterBlocked()
  @RequireGrant("events", GrantLevel.WRITE)
  @HttpCode(204)
  @Audit({ entityType: "event", action: "DELETE", idFrom: "param" })
  @ApiOperation({
    summary:
      "Soft-delete an event (owners: pre-publish and no active registrations; BDI and the bureau tier: always)",
  })
  async archive(@Param("id", ParseUUIDPipe) id: string, @CurrentUser() user: AuthenticatedUser) {
    await this.events.archive(id, user);
  }
}
