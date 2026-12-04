import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  UseGuards,
} from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import { AllowGroups } from "@common/auth/decorators/groups.decorator";
import { AllowStudents } from "@common/auth/decorators/allow-students.decorator";
import { AuthGroup } from "@common/auth/types";
import { Audit } from "@common/audit/audit.decorator";
import { InventoryAccessGuard } from "../guards/inventory-access.guard";
import { BDE_SCOPE, InventoryService } from "../services/inventory.service";
import { CreateStorageLocationDto, UpdateStorageLocationDto } from "../dto/inventory.dto";

/** Storage locations of the inventory: the container, and any room added later. */
@ApiTags("inventory")
@ApiBearerAuth()
@AllowGroups(AuthGroup.BDI, AuthGroup.BDE_STAFF, AuthGroup.STUDENTS)
@AllowStudents()
@UseGuards(InventoryAccessGuard)
@Controller("inventory/locations")
export class InventoryLocationsController {
  constructor(private readonly inventory: InventoryService) {}

  @Get()
  @ApiOperation({ summary: "Every storage location" })
  list() {
    return this.inventory.listLocations(BDE_SCOPE);
  }

  @Post()
  @Audit({ entityType: "storage_location" })
  @ApiOperation({ summary: "Add a storage location" })
  create(@Body() dto: CreateStorageLocationDto) {
    return this.inventory.createLocation(dto, BDE_SCOPE);
  }

  @Patch(":id")
  @Audit({ entityType: "storage_location", idFrom: "param" })
  @ApiOperation({ summary: "Rename or annotate a storage location" })
  update(@Param("id", ParseUUIDPipe) id: string, @Body() dto: UpdateStorageLocationDto) {
    return this.inventory.updateLocation(id, dto, BDE_SCOPE);
  }

  @Delete(":id")
  @Audit({ entityType: "storage_location", idFrom: "param" })
  @ApiOperation({ summary: "Remove an empty storage location" })
  remove(@Param("id", ParseUUIDPipe) id: string) {
    return this.inventory.removeLocation(id, BDE_SCOPE);
  }
}
