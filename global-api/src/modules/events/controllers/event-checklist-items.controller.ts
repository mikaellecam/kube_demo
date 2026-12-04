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
import { EventChecklistService } from "../services/event-checklist.service";
import { CreateChecklistItemDto, UpdateChecklistItemDto } from "../dto/event-checklist.dto";

const ENTITY = "event_checklist_item";

/**
 * The regulatory checklist library (GENERAL-168), edited by every BDE member
 * without a deploy. Editing it never rewrites existing projects' tasks.
 */
@ApiTags("events")
@ApiBearerAuth()
@Controller("event-checklist-items")
@AllowGroups(AuthGroup.BDI, AuthGroup.BDE_STAFF)
export class EventChecklistItemsController {
  constructor(private readonly checklist: EventChecklistService) {}

  @Get()
  @ApiOperation({ summary: "Every live checklist item, in order" })
  list() {
    return this.checklist.listItems();
  }

  @Post()
  @Audit({ entityType: ENTITY })
  @ApiOperation({ summary: "Add a checklist item" })
  create(@Body() dto: CreateChecklistItemDto) {
    return this.checklist.createItem(dto);
  }

  @Patch(":id")
  @Audit({ entityType: ENTITY, idFrom: "param" })
  @ApiOperation({
    summary: "Edit a checklist item; existing projects keep their tasks as they are",
  })
  update(@Param("id", ParseUUIDPipe) id: string, @Body() dto: UpdateChecklistItemDto) {
    return this.checklist.updateItem(id, dto);
  }

  @Delete(":id")
  @HttpCode(204)
  @Audit({ entityType: ENTITY, idFrom: "param" })
  @ApiOperation({ summary: "Delete a checklist item; tasks it created stay" })
  remove(@Param("id", ParseUUIDPipe) id: string) {
    return this.checklist.removeItem(id);
  }
}
