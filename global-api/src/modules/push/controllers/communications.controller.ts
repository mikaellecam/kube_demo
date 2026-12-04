import { Body, Controller, HttpCode, Post } from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import { AllowGroups } from "@common/auth/decorators/groups.decorator";
import { AllowWhileCharterBlocked } from "@common/auth/decorators/allow-while-charter-blocked.decorator";
import { CurrentUser } from "@common/auth/decorators/current-user.decorator";
import { AuthGroup, type AuthenticatedUser } from "@common/auth/types";
import { Audit } from "@common/audit/audit.decorator";
import { CommunicationsService } from "../services/communications.service";
import { BroadcastDto, PreviewAudienceDto } from "../dto/broadcast.dto";
import { ThrottleBroadcast } from "@common/throttler/throttling";
import { AcModule } from "@common/auth/decorators/ac-module.decorator";

/**
 * Staff compose + send notifications (push + in-DB) to an audience. Group-gated
 * + service-enforced authz: AC accounts (or a BDI acting as one) are scoped to
 * their own org; broad sends require the `communications` WRITE grant.
 */
@ApiTags("communications")
@ApiBearerAuth()
@Controller("communications")
@AllowGroups(AuthGroup.BDI, AuthGroup.BDE_STAFF, AuthGroup.AC_ACCOUNT)
@AcModule("application")
export class CommunicationsController {
  constructor(private readonly communications: CommunicationsService) {}

  @Post("preview")
  @AllowWhileCharterBlocked()
  @ThrottleBroadcast()
  @HttpCode(200)
  @ApiOperation({ summary: "Resolve an audience to a recipient count (confirm step)" })
  preview(@Body() dto: PreviewAudienceDto, @CurrentUser() user: AuthenticatedUser) {
    return this.communications.previewCount(dto.audience, user);
  }

  @Post("broadcasts")
  @ThrottleBroadcast()
  @HttpCode(202)
  @Audit({ entityType: "notification_campaign" })
  @ApiOperation({ summary: "Send a push + in-app notification to an audience" })
  broadcast(@Body() dto: BroadcastDto, @CurrentUser() user: AuthenticatedUser) {
    return this.communications.broadcast(
      {
        title: dto.title,
        body: dto.body,
        category: dto.category ?? "announcement",
        data: dto.data,
        audience: dto.audience,
      },
      user,
    );
  }
}
