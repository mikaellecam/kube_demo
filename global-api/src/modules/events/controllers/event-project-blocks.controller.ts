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
import { EventProjectBlocksService } from "../services/event-project-blocks.service";
import { CreateProjectBlockDto, UpdateProjectBlockDto } from "../dto/event-project-block.dto";

/**
 * An event project's hourly planning (GENERAL-169). Same gate as the project:
 * BDI and BDE staff by group. No `@Audit`: the service writes the feed itself.
 */
@ApiTags("events")
@ApiBearerAuth()
@Controller("event-projects/:projectId/planning")
@AllowGroups(AuthGroup.BDI, AuthGroup.BDE_STAFF)
export class EventProjectBlocksController {
  constructor(private readonly blocks: EventProjectBlocksService) {}

  @Get()
  @ApiOperation({ summary: "The project's planning blocks, in time order" })
  list(@Param("projectId", ParseUUIDPipe) projectId: string) {
    return this.blocks.list(projectId);
  }

  @Get("trash")
  @ApiOperation({ summary: "Deleted planning blocks, newest deletion first" })
  trash(@Param("projectId", ParseUUIDPipe) projectId: string) {
    return this.blocks.trash(projectId);
  }

  @Post()
  @ApiOperation({ summary: "Add a planning block" })
  create(
    @Param("projectId", ParseUUIDPipe) projectId: string,
    @Body() dto: CreateProjectBlockDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.blocks.create(projectId, dto, user);
  }

  @Patch(":blockId")
  @ApiOperation({ summary: "Edit a planning block" })
  update(
    @Param("projectId", ParseUUIDPipe) projectId: string,
    @Param("blockId", ParseUUIDPipe) blockId: string,
    @Body() dto: UpdateProjectBlockDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.blocks.update(projectId, blockId, dto, user);
  }

  @Delete(":blockId")
  @HttpCode(204)
  @ApiOperation({ summary: "Delete a planning block (soft, restorable)" })
  remove(
    @Param("projectId", ParseUUIDPipe) projectId: string,
    @Param("blockId", ParseUUIDPipe) blockId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.blocks.remove(projectId, blockId, user);
  }

  @Post(":blockId/restore")
  @ApiOperation({ summary: "Bring a deleted planning block back" })
  restore(
    @Param("projectId", ParseUUIDPipe) projectId: string,
    @Param("blockId", ParseUUIDPipe) blockId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.blocks.restore(projectId, blockId, user);
  }
}
