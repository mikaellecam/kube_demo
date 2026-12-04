import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Post } from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import { AllowStudents } from "@common/auth/decorators/allow-students.decorator";
import { RequireVerifiedStudent } from "@common/auth/decorators/require-verified-student.decorator";
import { CurrentUser } from "@common/auth/decorators/current-user.decorator";
import { type AuthenticatedUser } from "@common/auth/types";
import { Audit } from "@common/audit/audit.decorator";
import { RegistrationsService } from "../services/registrations.service";
import { RegisterEventDto } from "../dto/event.dto";

/**
 * Student-facing events surface (mobile). Approved events only; a sealed shotgun
 * never leaks its roster before publication. This contract is frozen now —
 * milestone 2 (mobile UI) builds against it. Open to students via
 * `@AllowStudents()`; staff/BDI may also read it.
 */
@ApiTags("events / public")
@ApiBearerAuth()
@Controller("events/public")
export class EventsPublicController {
  constructor(private readonly registrations: RegistrationsService) {}

  // ── Fixed segments first (route-ordering rule) ─────────────────────────────

  @Get()
  @AllowStudents()
  @ApiOperation({ summary: "List events visible to students (upcoming first)" })
  list(@CurrentUser() user: AuthenticatedUser) {
    return this.registrations.listVisible(user);
  }

  @Get("registrations/mine")
  @AllowStudents()
  @ApiOperation({ summary: "My registrations with their outcome / state" })
  mine(@CurrentUser() user: AuthenticatedUser) {
    return this.registrations.listMine(user);
  }

  // ── Parameterized routes ───────────────────────────────────────────────────

  @Get(":id")
  @AllowStudents()
  @ApiOperation({ summary: "Event detail + my registration state" })
  detail(@Param("id", ParseUUIDPipe) id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.registrations.findVisible(id, user);
  }

  @Post(":id/register")
  @RequireVerifiedStudent()
  @AllowStudents()
  @Audit({ entityType: "event_registration" })
  @ApiOperation({ summary: "Register for an event" })
  register(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() dto: RegisterEventDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.registrations.register(id, user, dto);
  }

  @Delete(":id/register")
  @AllowStudents()
  @Audit({ entityType: "event_registration", action: "DELETE", idFrom: "param" })
  @ApiOperation({ summary: "Cancel my registration" })
  cancel(@Param("id", ParseUUIDPipe) id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.registrations.cancel(id, user);
  }
}
