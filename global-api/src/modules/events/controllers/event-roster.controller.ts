import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query } from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import { AllowGroups } from "@common/auth/decorators/groups.decorator";
import { AllowWhileCharterBlocked } from "@common/auth/decorators/allow-while-charter-blocked.decorator";
import { CurrentUser } from "@common/auth/decorators/current-user.decorator";
import { AuthGroup, type AuthenticatedUser } from "@common/auth/types";
import { Audit } from "@common/audit/audit.decorator";
import { EventsService } from "../services/events.service";
import { RegistrationsService } from "../services/registrations.service";
import { AdjustRegistrationDto, EventQueryDto, SwapRegistrationDto } from "../dto/event.dto";
import { AcModule } from "@common/auth/decorators/ac-module.decorator";

/**
 * The event surfaces a member of the organising pôle reaches WITHOUT an
 * `events` grant: their pôle's events, the shotgun list, its edits and its
 * history. Everything else about an event (authoring, moderation, publishing)
 * stays on `EventsController`, where every route requires the grant.
 *
 * No `@RequireGrant` here, on purpose, like the cotisant register: who may see
 * or edit depends on the event's pôle and on the person behind the login, which
 * no guard can see. Every route goes through `EventAccessService` in the
 * service, and grant-coverage.spec.ts pins that wiring. The A&C path is
 * unchanged: an A&C account only ever reaches its own org's events.
 */
@ApiTags("events")
@ApiBearerAuth()
@Controller("events")
@AllowGroups(AuthGroup.BDI, AuthGroup.BDE_STAFF, AuthGroup.AC_ACCOUNT)
@AcModule("events")
export class EventRosterController {
  constructor(
    private readonly events: EventsService,
    private readonly registrations: RegistrationsService,
  ) {}

  // ── Fixed segments first (route-ordering rule) ─────────────────────────────
  @Get("mine")
  @ApiOperation({
    summary: "List my events (AC: own org; events grant: all; otherwise: my pôles' events)",
  })
  listMine(@Query() query: EventQueryDto, @CurrentUser() user: AuthenticatedUser) {
    return this.events.listMine(query, user);
  }

  @Get("mine/:id")
  @ApiOperation({ summary: "Get one event I may see, with counts and whether I may edit its list" })
  findOwn(@Param("id", ParseUUIDPipe) id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.events.findOwn(id, user);
  }

  @Get(":id/registrations")
  @ApiOperation({ summary: "Roster for an event with the provisional FCFS split" })
  registrationsFor(@Param("id", ParseUUIDPipe) id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.registrations.listForEvent(id, user);
  }

  @Get(":id/history")
  @ApiOperation({ summary: "Who changed the shotgun list, and how, oldest first" })
  history(@Param("id", ParseUUIDPipe) id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.registrations.history(id, user);
  }

  @Post(":id/registrations/swap")
  @AllowWhileCharterBlocked()
  @Audit({ entityType: "event", action: "UPDATE", idFrom: "param" })
  @ApiOperation({
    summary: "Give a confirmed spot to another student; the one swapped out is excluded",
  })
  swap(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() dto: SwapRegistrationDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.registrations.swap(id, dto, user);
  }

  @Patch(":id/registrations/:regId")
  @AllowWhileCharterBlocked()
  @Audit({
    entityType: "event_registration",
    action: "UPDATE",
    idFrom: "param",
    paramName: "regId",
  })
  @ApiOperation({
    summary: "Exclude / re-include a registration; after publication a freed spot is refilled",
  })
  adjustRegistration(
    @Param("id", ParseUUIDPipe) id: string,
    @Param("regId", ParseUUIDPipe) regId: string,
    @Body() dto: AdjustRegistrationDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.registrations.adjust(id, regId, dto.exclude, user);
  }
}
