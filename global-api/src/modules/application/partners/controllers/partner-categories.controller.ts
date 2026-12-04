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
import { PartnerCategoriesService } from "../services/partner-categories.service";
import {
  CategoryListQueryDto,
  CreatePartnerCategoryDto,
  UpdatePartnerCategoryDto,
} from "../dto/partner-category.dto";

/**
 * Master list of partner categories (the mobile filter chips). Reads are open to
 * BDI + BDE staff (the partner form consumes the list to build its picker);
 * writes require the `partenaires:write` grant — BDI bypasses. Slug is immutable,
 * so PATCH only renames/reorders. Mirrors PlaceCategoriesController.
 */
@ApiTags("partners")
@ApiBearerAuth()
@Controller("application/partner-categories")
@AllowGroups(AuthGroup.BDI, AuthGroup.BDE_STAFF)
export class PartnerCategoriesController {
  constructor(private readonly categories: PartnerCategoriesService) {}

  @Get()
  @ApiOperation({ summary: "List partner categories" })
  list(@Query() query: CategoryListQueryDto) {
    return this.categories.list(query.status);
  }

  @Get(":id")
  findOne(@Param("id", ParseUUIDPipe) id: string) {
    return this.categories.findById(id);
  }

  @Post()
  @RequireGrant("partenaires", GrantLevel.WRITE)
  @Audit({ entityType: "partner_category" })
  @ApiOperation({ summary: "Create a partner category" })
  create(@Body() dto: CreatePartnerCategoryDto) {
    return this.categories.create(dto);
  }

  @Patch(":id")
  @RequireGrant("partenaires", GrantLevel.WRITE)
  @Audit({ entityType: "partner_category", idFrom: "param" })
  @ApiOperation({ summary: "Rename / reorder a partner category (slug is immutable)" })
  update(@Param("id", ParseUUIDPipe) id: string, @Body() dto: UpdatePartnerCategoryDto) {
    return this.categories.update(id, dto);
  }

  @Delete(":id")
  @RequireGrant("partenaires", GrantLevel.WRITE)
  @HttpCode(204)
  @Audit({ entityType: "partner_category", action: "DELETE", idFrom: "param" })
  @ApiOperation({ summary: "Archive a partner category (soft delete)" })
  async archive(@Param("id", ParseUUIDPipe) id: string) {
    await this.categories.archive(id);
  }

  @Post(":id/restore")
  @RequireGrant("partenaires", GrantLevel.WRITE)
  @Audit({ entityType: "partner_category", action: "UPDATE", idFrom: "param" })
  @ApiOperation({ summary: "Restore an archived partner category" })
  restore(@Param("id", ParseUUIDPipe) id: string) {
    return this.categories.restore(id);
  }
}
