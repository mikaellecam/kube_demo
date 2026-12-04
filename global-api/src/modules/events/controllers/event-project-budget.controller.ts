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
import { EventProjectBudgetService } from "../services/event-project-budget.service";
import { CreateBudgetLineDto, UpdateBudgetLineDto } from "../dto/event-project-budget.dto";

/**
 * A project's planned budget (GENERAL-172). Same gate as the project; the
 * treasury actuals are narrowed to treasury READ in the service. No `@Audit`:
 * the service writes the feed itself.
 */
@ApiTags("events")
@ApiBearerAuth()
@Controller("event-projects/:projectId/budget")
@AllowGroups(AuthGroup.BDI, AuthGroup.BDE_STAFF)
export class EventProjectBudgetController {
  constructor(private readonly budget: EventProjectBudgetService) {}

  @Get()
  @ApiOperation({
    summary: "Planned lines and totals, plus the treasury actuals for treasury readers",
  })
  summary(
    @Param("projectId", ParseUUIDPipe) projectId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.budget.summary(projectId, user);
  }

  @Get("trash")
  @ApiOperation({ summary: "The project's deleted budget lines" })
  trash(@Param("projectId", ParseUUIDPipe) projectId: string) {
    return this.budget.trash(projectId);
  }

  @Post()
  @ApiOperation({ summary: "Add a planned budget line" })
  create(
    @Param("projectId", ParseUUIDPipe) projectId: string,
    @Body() dto: CreateBudgetLineDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.budget.create(projectId, dto, user);
  }

  @Patch(":lineId")
  @ApiOperation({ summary: "Edit a planned budget line" })
  update(
    @Param("projectId", ParseUUIDPipe) projectId: string,
    @Param("lineId", ParseUUIDPipe) lineId: string,
    @Body() dto: UpdateBudgetLineDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.budget.update(projectId, lineId, dto, user);
  }

  @Delete(":lineId")
  @HttpCode(204)
  @ApiOperation({ summary: "Delete a budget line (soft, restorable)" })
  remove(
    @Param("projectId", ParseUUIDPipe) projectId: string,
    @Param("lineId", ParseUUIDPipe) lineId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.budget.remove(projectId, lineId, user);
  }

  @Post(":lineId/restore")
  @ApiOperation({ summary: "Bring a deleted budget line back" })
  restore(
    @Param("projectId", ParseUUIDPipe) projectId: string,
    @Param("lineId", ParseUUIDPipe) lineId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.budget.restore(projectId, lineId, user);
  }
}
