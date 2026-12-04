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
import { AuthGroup } from "@common/auth/types";
import { Audit } from "@common/audit/audit.decorator";
import { EventProjectsService } from "../services/event-projects.service";
import { EventProjectTypeDto, UpdateEventProjectTypeDto } from "../dto/event-project.dto";

const ENTITY = "event_project_type";

/**
 * The event project types list, edited by every BDE member like the rest of the
 * project space. Same gate as `EventProjectsController`: the class-level
 * `@AllowGroups` is the whole story, and keeps A&C accounts out.
 */
@ApiTags("events")
@ApiBearerAuth()
@Controller("event-project-types")
@AllowGroups(AuthGroup.BDI, AuthGroup.BDE_STAFF)
export class EventProjectTypesController {
  constructor(private readonly projects: EventProjectsService) {}

  @Get()
  @ApiOperation({ summary: "Every live project type, by name" })
  list() {
    return this.projects.listTypes();
  }

  @Post()
  @Audit({ entityType: ENTITY })
  @ApiOperation({ summary: "Add a project type" })
  create(@Body() dto: EventProjectTypeDto) {
    return this.projects.createType(dto.name, dto.defaultCharacteristicIds);
  }

  @Patch(":id")
  @Audit({ entityType: ENTITY, idFrom: "param" })
  @ApiOperation({ summary: "Rename a project type or change the characteristics it pre-ticks" })
  update(@Param("id", ParseUUIDPipe) id: string, @Body() dto: UpdateEventProjectTypeDto) {
    return this.projects.updateType(id, dto);
  }

  @Delete(":id")
  @HttpCode(204)
  @Audit({ entityType: ENTITY, idFrom: "param" })
  @ApiOperation({ summary: "Delete a project type; projects filed under it keep its name" })
  remove(@Param("id", ParseUUIDPipe) id: string) {
    return this.projects.removeType(id);
  }
}
