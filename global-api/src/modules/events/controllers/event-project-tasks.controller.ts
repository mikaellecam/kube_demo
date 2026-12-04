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
import { EventProjectTasksService } from "../services/event-project-tasks.service";
import { CreateEventTaskDto, UpdateEventTaskDto } from "../dto/event-project-task.dto";

/**
 * An event project's task board (GENERAL-162). Same gate as the project: BDI and
 * BDE staff by group, no grant, no per-project role. No `@Audit`: the service
 * writes the project's activity feed itself (GENERAL-164).
 */
@ApiTags("events")
@ApiBearerAuth()
@Controller("event-projects/:projectId/tasks")
@AllowGroups(AuthGroup.BDI, AuthGroup.BDE_STAFF)
export class EventProjectTasksController {
  constructor(private readonly tasks: EventProjectTasksService) {}

  @Get()
  @ApiOperation({ summary: "The project's tasks, by column then position" })
  list(@Param("projectId", ParseUUIDPipe) projectId: string) {
    return this.tasks.list(projectId);
  }

  @Get("trash")
  @ApiOperation({ summary: "The project's deleted tasks, newest deletion first" })
  trash(@Param("projectId", ParseUUIDPipe) projectId: string) {
    return this.tasks.trash(projectId);
  }

  @Post()
  @ApiOperation({ summary: "Add a task; without a position it goes to the end of its column" })
  create(
    @Param("projectId", ParseUUIDPipe) projectId: string,
    @Body() dto: CreateEventTaskDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.tasks.create(projectId, dto, user);
  }

  @Patch(":taskId")
  @ApiOperation({ summary: "Edit or move a task; assigneeIds replaces the list" })
  update(
    @Param("projectId", ParseUUIDPipe) projectId: string,
    @Param("taskId", ParseUUIDPipe) taskId: string,
    @Body() dto: UpdateEventTaskDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.tasks.update(projectId, taskId, dto, user);
  }

  @Delete(":taskId")
  @HttpCode(204)
  @ApiOperation({ summary: "Delete a task (soft, restorable)" })
  remove(
    @Param("projectId", ParseUUIDPipe) projectId: string,
    @Param("taskId", ParseUUIDPipe) taskId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.tasks.remove(projectId, taskId, user);
  }

  @Post(":taskId/restore")
  @ApiOperation({ summary: "Bring a deleted task back, assignees included" })
  restore(
    @Param("projectId", ParseUUIDPipe) projectId: string,
    @Param("taskId", ParseUUIDPipe) taskId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.tasks.restore(projectId, taskId, user);
  }
}
