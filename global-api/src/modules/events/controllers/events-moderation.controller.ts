import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query } from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import { AllowGroups } from "@common/auth/decorators/groups.decorator";
import { RequireGrant } from "@common/auth/decorators/grant.decorator";
import { CurrentUser } from "@common/auth/decorators/current-user.decorator";
import { AuthGroup, GrantLevel, type AuthenticatedUser } from "@common/auth/types";
import { Audit } from "@common/audit/audit.decorator";
import { EventsService } from "../services/events.service";
import { EventModerationQueryDto, RejectEventDto } from "../dto/event.dto";

/**
 * BDE moderation queue for events — the human gate before an event is visible
 * to students. Gated by the "events" grant: READ to view the queue, WRITE to
 * approve/reject (BDI bypasses).
 */
@ApiTags("events")
@ApiBearerAuth()
@Controller("events/moderation")
@AllowGroups(AuthGroup.BDI, AuthGroup.BDE_STAFF)
export class EventsModerationController {
  constructor(private readonly events: EventsService) {}

  @Get()
  @RequireGrant("events", GrantLevel.READ)
  @ApiOperation({ summary: "List events for moderation; filter by status" })
  list(@Query() query: EventModerationQueryDto) {
    return this.events.listForModeration(query);
  }

  @Get(":id")
  @RequireGrant("events", GrantLevel.READ)
  @ApiOperation({ summary: "Get one event for moderation" })
  findOne(@Param("id", ParseUUIDPipe) id: string) {
    return this.events.findForModeration(id);
  }

  @Post(":id/approve")
  @RequireGrant("events", GrantLevel.WRITE)
  @Audit({ entityType: "event", action: "UPDATE", idFrom: "param" })
  @ApiOperation({ summary: "Approve a pending event — it becomes visible to students" })
  approve(@Param("id", ParseUUIDPipe) id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.events.approve(id, user);
  }

  @Post(":id/reject")
  @RequireGrant("events", GrantLevel.WRITE)
  @Audit({ entityType: "event", action: "UPDATE", idFrom: "param" })
  @ApiOperation({ summary: "Reject a pending event with a reason" })
  reject(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() dto: RejectEventDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.events.reject(id, user, dto.reason);
  }
}
