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
  Query,
} from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import { AllowGroups } from "@common/auth/decorators/groups.decorator";
import { RequireGrant } from "@common/auth/decorators/grant.decorator";
import { AuthGroup, GrantLevel } from "@common/auth/types";
import { Audit } from "@common/audit/audit.decorator";
import { PlaceCategoriesService } from "../services/place-categories.service";
import {
  CategoryListQueryDto,
  CreatePlaceCategoryDto,
  UpdatePlaceCategoryDto,
} from "../dto/place-category.dto";

/**
 * Master list of campus-map place categories (the filter chips). Reads are open
 * to BDI + BDE staff (the BDI admin page consumes the list); writes require the
 * `carte:write` grant — BDI bypasses. Slug is immutable, so PATCH only
 * renames/reorders. Mirrors AcCategoriesController.
 */
@ApiTags("carte")
@ApiBearerAuth()
@Controller("carte/place-categories")
@AllowGroups(AuthGroup.BDI, AuthGroup.BDE_STAFF)
export class PlaceCategoriesController {
  constructor(private readonly categories: PlaceCategoriesService) {}

  @Get()
  @ApiOperation({ summary: "List place categories" })
  list(@Query() query: CategoryListQueryDto) {
    return this.categories.list(query.status);
  }

  @Get(":id")
  findOne(@Param("id", ParseUUIDPipe) id: string) {
    return this.categories.findById(id);
  }

  @Post()
  @RequireGrant("carte", GrantLevel.WRITE)
  @Audit({ entityType: "place_category" })
  @ApiOperation({ summary: "Create a place category" })
  create(@Body() dto: CreatePlaceCategoryDto) {
    return this.categories.create(dto);
  }

  @Patch(":id")
  @RequireGrant("carte", GrantLevel.WRITE)
  @Audit({ entityType: "place_category", idFrom: "param" })
  @ApiOperation({ summary: "Rename / reorder a place category (slug is immutable)" })
  update(@Param("id", ParseUUIDPipe) id: string, @Body() dto: UpdatePlaceCategoryDto) {
    return this.categories.update(id, dto);
  }

  @Delete(":id")
  @RequireGrant("carte", GrantLevel.WRITE)
  @HttpCode(204)
  @Audit({ entityType: "place_category", action: "DELETE", idFrom: "param" })
  @ApiOperation({ summary: "Archive a place category (soft delete)" })
  async archive(@Param("id", ParseUUIDPipe) id: string) {
    await this.categories.archive(id);
  }

  @Post(":id/restore")
  @RequireGrant("carte", GrantLevel.WRITE)
  @Audit({ entityType: "place_category", action: "UPDATE", idFrom: "param" })
  @ApiOperation({ summary: "Restore an archived place category" })
  restore(@Param("id", ParseUUIDPipe) id: string) {
    return this.categories.restore(id);
  }
}
