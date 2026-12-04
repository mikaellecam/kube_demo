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
  Put,
  Query,
  UploadedFile,
  UseInterceptors,
} from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import { IMAGE_UPLOAD_LIMITS } from "@common/files/upload-limits";
import { ApiBearerAuth, ApiConsumes, ApiOperation, ApiTags } from "@nestjs/swagger";
import { AllowGroups } from "@common/auth/decorators/groups.decorator";
import { RequireGrant } from "@common/auth/decorators/grant.decorator";
import { CurrentUser } from "@common/auth/decorators/current-user.decorator";
import { AuthGroup, GrantLevel, type AuthenticatedUser } from "@common/auth/types";
import { Audit } from "@common/audit/audit.decorator";
import { PlacesService } from "../services/places.service";
import { ThrottleUpload } from "@common/throttler/throttling";
import {
  CreatePlaceDto,
  PlaceListQueryDto,
  SetPlaceCategoriesDto,
  UpdatePlaceDto,
  UpsertMyPlaceDto,
} from "../dto/place.dto";

/**
 * BDI management of standalone campus places (buildings, cafés, bars, partners…)
 * + hide/override of any marker (incl. A&C pins). Open to BDI + BDE staff; reads
 * need the `carte` grant, writes need `carte:write` (BDI bypasses both). A&C-owned
 * places are edited by the A&C via /carte/my-place — here they can only be
 * hidden / archived.
 */
@ApiTags("carte")
@ApiBearerAuth()
@Controller("carte/places-admin")
@AllowGroups(AuthGroup.BDI, AuthGroup.BDE_STAFF)
export class PlacesAdminController {
  constructor(private readonly places: PlacesService) {}

  @Get()
  @RequireGrant("carte", GrantLevel.READ)
  @ApiOperation({ summary: "List all campus places (admin; includes hidden)" })
  list(@Query() query: PlaceListQueryDto) {
    return this.places.listAdmin(query);
  }

  @Post()
  @RequireGrant("carte", GrantLevel.WRITE)
  @Audit({ entityType: "place" })
  @ApiOperation({ summary: "Create a standalone place" })
  create(@Body() dto: CreatePlaceDto, @CurrentUser() user: AuthenticatedUser) {
    return this.places.createPlace(dto, user.sub);
  }

  @Post("image")
  @ThrottleUpload()
  @RequireGrant("carte", GrantLevel.WRITE)
  @UseInterceptors(FileInterceptor("file", { limits: IMAGE_UPLOAD_LIMITS }))
  @ApiConsumes("multipart/form-data")
  @ApiOperation({ summary: "Upload a marker photo; returns its URL" })
  uploadImage(@UploadedFile() file: Express.Multer.File) {
    return this.places.uploadPlaceImage(file);
  }

  // ── A&C pins (BDI may place/move any A&C's single marker) ──────────────────
  // Declared before the `:id` routes so the literal "ac" segments win.

  @Get("ac-orgs")
  @RequireGrant("carte", GrantLevel.READ)
  @ApiOperation({ summary: "List A&C orgs with their current pin (place/move picker)" })
  listAcOrgs() {
    return this.places.listAcOrgs();
  }

  @Put("ac/:orgId")
  @RequireGrant("carte", GrantLevel.WRITE)
  @Audit({ entityType: "place", action: "UPDATE", idFrom: "param" })
  @ApiOperation({ summary: "Create or move an A&C's map pin (by org)" })
  setAcPlace(@Param("orgId", ParseUUIDPipe) orgId: string, @Body() dto: UpsertMyPlaceDto) {
    return this.places.upsertMyAcPlace(orgId, dto);
  }

  @Patch(":id")
  @RequireGrant("carte", GrantLevel.WRITE)
  @Audit({ entityType: "place", idFrom: "param" })
  @ApiOperation({ summary: "Update a standalone place" })
  update(@Param("id", ParseUUIDPipe) id: string, @Body() dto: UpdatePlaceDto) {
    return this.places.updatePlace(id, dto);
  }

  @Put(":id/categories")
  @RequireGrant("carte", GrantLevel.WRITE)
  @Audit({ entityType: "place", action: "UPDATE", idFrom: "param" })
  @ApiOperation({ summary: "Replace a place's categories (max 5)" })
  setCategories(@Param("id", ParseUUIDPipe) id: string, @Body() dto: SetPlaceCategoriesDto) {
    return this.places.setCategories(id, dto.categoryIds);
  }

  @Post(":id/hide")
  @RequireGrant("carte", GrantLevel.WRITE)
  @Audit({ entityType: "place", action: "UPDATE", idFrom: "param" })
  @ApiOperation({ summary: "Hide a marker from the public map" })
  hide(@Param("id", ParseUUIDPipe) id: string) {
    return this.places.setHidden(id, true);
  }

  @Post(":id/unhide")
  @RequireGrant("carte", GrantLevel.WRITE)
  @Audit({ entityType: "place", action: "UPDATE", idFrom: "param" })
  @ApiOperation({ summary: "Un-hide a marker" })
  unhide(@Param("id", ParseUUIDPipe) id: string) {
    return this.places.setHidden(id, false);
  }

  @Post(":id/restore")
  @RequireGrant("carte", GrantLevel.WRITE)
  @Audit({ entityType: "place", action: "UPDATE", idFrom: "param" })
  @ApiOperation({ summary: "Restore an archived place" })
  restore(@Param("id", ParseUUIDPipe) id: string) {
    return this.places.restore(id);
  }

  @Delete(":id")
  @RequireGrant("carte", GrantLevel.WRITE)
  @HttpCode(204)
  @Audit({ entityType: "place", action: "DELETE", idFrom: "param" })
  @ApiOperation({ summary: "Archive a place (soft delete)" })
  async archive(@Param("id", ParseUUIDPipe) id: string) {
    await this.places.archive(id);
  }
}
