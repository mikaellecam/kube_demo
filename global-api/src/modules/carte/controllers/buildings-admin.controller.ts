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
import { CampusBuildingsService } from "../services/campus-buildings.service";
import {
  CreateCampusBuildingDto,
  MergeBuildingsDto,
  UpdateCampusBuildingDto,
} from "../dto/campus-building.dto";

/**
 * BDI management of campus buildings: classify each (INSA / UTILITY / OTHER),
 * rename, and remove the irrelevant ones (cleanup). Geometry is seeded from OSM
 * and not edited here. Reads come from the public GET /api/carte/buildings; this
 * controller is writes only. Open to BDI + BDE staff with the `carte:write` grant.
 */
@ApiTags("carte")
@ApiBearerAuth()
@Controller("carte/buildings-admin")
@AllowGroups(AuthGroup.BDI, AuthGroup.BDE_STAFF)
export class BuildingsAdminController {
  constructor(private readonly buildings: CampusBuildingsService) {}

  @Post()
  @RequireGrant("carte", GrantLevel.WRITE)
  @Audit({ entityType: "campus_building" })
  @ApiOperation({ summary: "Register a building (footprint captured from the basemap)" })
  create(@Body() dto: CreateCampusBuildingDto) {
    return this.buildings.create(dto);
  }

  @Patch(":id")
  @RequireGrant("carte", GrantLevel.WRITE)
  @Audit({ entityType: "campus_building", idFrom: "param" })
  @ApiOperation({ summary: "Set a building's category / name" })
  update(@Param("id", ParseUUIDPipe) id: string, @Body() dto: UpdateCampusBuildingDto) {
    return this.buildings.update(id, dto);
  }

  @Post(":id/merge")
  @RequireGrant("carte", GrantLevel.WRITE)
  @Audit({ entityType: "campus_building", action: "UPDATE", idFrom: "param" })
  @ApiOperation({ summary: "Merge split footprints into this building" })
  merge(@Param("id", ParseUUIDPipe) id: string, @Body() dto: MergeBuildingsDto) {
    return this.buildings.merge(id, dto.absorbedIds, dto.geometry);
  }

  @Post(":id/restore")
  @RequireGrant("carte", GrantLevel.WRITE)
  @Audit({ entityType: "campus_building", action: "UPDATE", idFrom: "param" })
  @ApiOperation({ summary: "Restore a removed building" })
  restore(@Param("id", ParseUUIDPipe) id: string) {
    return this.buildings.restore(id);
  }

  @Delete(":id")
  @RequireGrant("carte", GrantLevel.WRITE)
  @HttpCode(204)
  @Audit({ entityType: "campus_building", action: "DELETE", idFrom: "param" })
  @ApiOperation({ summary: "Remove a building from the map (soft delete)" })
  async remove(@Param("id", ParseUUIDPipe) id: string) {
    await this.buildings.remove(id);
  }
}
