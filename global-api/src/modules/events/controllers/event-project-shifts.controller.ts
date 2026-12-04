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
} from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import { AllowGroups } from "@common/auth/decorators/groups.decorator";
import { CurrentUser } from "@common/auth/decorators/current-user.decorator";
import { AuthGroup, type AuthenticatedUser } from "@common/auth/types";
import { EventProjectShiftsService } from "../services/event-project-shifts.service";
import { CreateProjectShiftDto, UpdateProjectShiftDto } from "../dto/event-project-shift.dto";

/**
 * An event project's staff shifts (GENERAL-170). Same gate as the project: BDI
 * and BDE staff by group. No `@Audit`: the service writes the feed itself.
 */
@ApiTags("events")
@ApiBearerAuth()
@Controller("event-projects/:projectId/shifts")
@AllowGroups(AuthGroup.BDI, AuthGroup.BDE_STAFF)
export class EventProjectShiftsController {
  constructor(private readonly shifts: EventProjectShiftsService) {}

  // ── Fixed segments first (route-ordering rule) ─────────────────────────────

  @Get()
  @ApiOperation({ summary: "The project's staff shifts, in time order, with who is on each" })
  list(@Param("projectId", ParseUUIDPipe) projectId: string) {
    return this.shifts.list(projectId);
  }

  @Get("roles")
  @ApiOperation({ summary: "Roles already used in any project, for suggestions" })
  roles() {
    return this.shifts.roles();
  }

  @Get("trash")
  @ApiOperation({ summary: "Deleted shifts, newest deletion first" })
  trash(@Param("projectId", ParseUUIDPipe) projectId: string) {
    return this.shifts.trash(projectId);
  }

  @Post()
  @ApiOperation({ summary: "Add a staff shift" })
  create(
    @Param("projectId", ParseUUIDPipe) projectId: string,
    @Body() dto: CreateProjectShiftDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.shifts.create(projectId, dto, user);
  }

  // ── Parameterized ──────────────────────────────────────────────────────────

  @Patch(":shiftId")
  @ApiOperation({ summary: "Edit a shift; assigneeIds replaces who is on it" })
  update(
    @Param("projectId", ParseUUIDPipe) projectId: string,
    @Param("shiftId", ParseUUIDPipe) shiftId: string,
    @Body() dto: UpdateProjectShiftDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.shifts.update(projectId, shiftId, dto, user);
  }

  @Delete(":shiftId")
  @HttpCode(204)
  @ApiOperation({ summary: "Delete a shift (soft, restorable)" })
  remove(
    @Param("projectId", ParseUUIDPipe) projectId: string,
    @Param("shiftId", ParseUUIDPipe) shiftId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.shifts.remove(projectId, shiftId, user);
  }

  @Post(":shiftId/restore")
  @ApiOperation({ summary: "Bring a deleted shift back, with its people" })
  restore(
    @Param("projectId", ParseUUIDPipe) projectId: string,
    @Param("shiftId", ParseUUIDPipe) shiftId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.shifts.restore(projectId, shiftId, user);
  }
}
