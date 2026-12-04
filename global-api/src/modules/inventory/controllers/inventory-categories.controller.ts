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
import { InventoryCategoryDto } from "../dto/inventory.dto";

const ENTITY = "inventory_category";

/** The inventory's managed category list. Same gate as the rest of the inventory. */
@ApiTags("inventory")
@ApiBearerAuth()
@AllowGroups(AuthGroup.BDI, AuthGroup.BDE_STAFF, AuthGroup.STUDENTS)
@AllowStudents()
@UseGuards(InventoryAccessGuard)
@Controller("inventory/categories")
export class InventoryCategoriesController {
  constructor(private readonly inventory: InventoryService) {}

  @Get()
  @ApiOperation({ summary: "Every live category, by name" })
  list() {
    return this.inventory.listCategories(BDE_SCOPE);
  }

  @Post()
  @Audit({ entityType: ENTITY })
  @ApiOperation({ summary: "Add a category" })
  create(@Body() dto: InventoryCategoryDto) {
    return this.inventory.createCategory(dto.name, BDE_SCOPE);
  }

  @Patch(":id")
  @Audit({ entityType: ENTITY, idFrom: "param" })
  @ApiOperation({ summary: "Rename a category" })
  rename(@Param("id", ParseUUIDPipe) id: string, @Body() dto: InventoryCategoryDto) {
    return this.inventory.renameCategory(id, dto.name, BDE_SCOPE);
  }

  @Delete(":id")
  @Audit({ entityType: ENTITY, idFrom: "param" })
  @ApiOperation({ summary: "Delete a category; its items become uncategorised" })
  remove(@Param("id", ParseUUIDPipe) id: string) {
    return this.inventory.removeCategory(id, BDE_SCOPE);
  }
}
