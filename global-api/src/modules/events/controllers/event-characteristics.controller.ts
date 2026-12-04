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
import { EventCharacteristicDto } from "../dto/event-checklist.dto";

const ENTITY = "event_characteristic";

/** What an event involves (GENERAL-168), edited by every BDE member; same gate as projects. */
@ApiTags("events")
@ApiBearerAuth()
@Controller("event-characteristics")
@AllowGroups(AuthGroup.BDI, AuthGroup.BDE_STAFF)
export class EventCharacteristicsController {
  constructor(private readonly checklist: EventChecklistService) {}

  @Get()
  @ApiOperation({ summary: "Every live characteristic, by name" })
  list() {
    return this.checklist.listCharacteristics();
  }

  @Post()
  @Audit({ entityType: ENTITY })
  @ApiOperation({ summary: "Add a characteristic" })
  create(@Body() dto: EventCharacteristicDto) {
    return this.checklist.createCharacteristic(dto.name);
  }

  @Patch(":id")
  @Audit({ entityType: ENTITY, idFrom: "param" })
  @ApiOperation({ summary: "Rename a characteristic" })
  rename(@Param("id", ParseUUIDPipe) id: string, @Body() dto: EventCharacteristicDto) {
    return this.checklist.renameCharacteristic(id, dto.name);
  }

  @Delete(":id")
  @HttpCode(204)
  @Audit({ entityType: ENTITY, idFrom: "param" })
  @ApiOperation({ summary: "Delete a characteristic; projects that ticked it keep it" })
  remove(@Param("id", ParseUUIDPipe) id: string) {
    return this.checklist.removeCharacteristic(id);
  }
}
