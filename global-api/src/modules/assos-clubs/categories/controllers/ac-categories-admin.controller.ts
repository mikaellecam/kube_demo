import {
  Body,
  Controller,
  Delete,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
} from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import { AllowGroups } from "@common/auth/decorators/groups.decorator";
import { RequireGrant } from "@common/auth/decorators/grant.decorator";
import { AuthGroup, GrantLevel } from "@common/auth/types";
import { Audit } from "@common/audit/audit.decorator";
import { AcCategoriesService } from "@modules/organizations/services/ac-categories.service";
import {
  CreateAcCategoryDto,
  UpdateAcCategoryDto,
} from "@modules/organizations/dto/ac-category.dto";

/**
 * Curation of the shared A&C theme catalogue. Writes only, on assos-clubs WRITE.
 *
 * The reads stay at GET /api/ac-categories, reachable by A&C accounts, because
 * the theme picker on a club's own page needs them. That is the audience split:
 * the catalogue every club picks from is BDE property, the picking is the club's.
 *
 * Slugs are immutable (they are the mobile filter key), so PATCH only renames
 * and reorders.
 */
@ApiTags("assos-clubs")
@ApiBearerAuth()
@Controller("assos-clubs/categories")
@AllowGroups(AuthGroup.BDI, AuthGroup.BDE_STAFF)
export class AcCategoriesAdminController {
  constructor(private readonly categories: AcCategoriesService) {}

  @Post()
  @RequireGrant("assos-clubs", GrantLevel.WRITE)
  @Audit({ entityType: "ac_category" })
  @ApiOperation({ summary: "Create a theme" })
  create(@Body() dto: CreateAcCategoryDto) {
    return this.categories.create(dto);
  }

  @Patch(":id")
  @RequireGrant("assos-clubs", GrantLevel.WRITE)
  @Audit({ entityType: "ac_category", idFrom: "param" })
  @ApiOperation({ summary: "Rename or reorder a theme (slug is immutable)" })
  update(@Param("id", ParseUUIDPipe) id: string, @Body() dto: UpdateAcCategoryDto) {
    return this.categories.update(id, dto);
  }

  @Delete(":id")
  @RequireGrant("assos-clubs", GrantLevel.WRITE)
  @HttpCode(204)
  @Audit({ entityType: "ac_category", action: "DELETE", idFrom: "param" })
  @ApiOperation({ summary: "Archive a theme (soft delete)" })
  async archive(@Param("id", ParseUUIDPipe) id: string) {
    await this.categories.archive(id);
  }

  @Post(":id/restore")
  @RequireGrant("assos-clubs", GrantLevel.WRITE)
  @Audit({ entityType: "ac_category", action: "UPDATE", idFrom: "param" })
  @ApiOperation({ summary: "Restore an archived theme" })
  restore(@Param("id", ParseUUIDPipe) id: string) {
    return this.categories.restore(id);
  }
}
