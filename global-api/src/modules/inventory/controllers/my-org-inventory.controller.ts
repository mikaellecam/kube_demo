import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Res,
  UploadedFile,
  UseInterceptors,
} from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import { ApiBearerAuth, ApiConsumes, ApiOperation, ApiTags } from "@nestjs/swagger";
import type { Response } from "express";
import { AcModule } from "@common/auth/decorators/ac-module.decorator";
import { AllowGroups } from "@common/auth/decorators/groups.decorator";
import { CurrentUser } from "@common/auth/decorators/current-user.decorator";
import { AuthGroup, effectiveOrgId, type AuthenticatedUser } from "@common/auth/types";
import { Audit } from "@common/audit/audit.decorator";
import { IMAGE_UPLOAD_LIMITS } from "@common/files/upload-limits";
import { ThrottleUpload } from "@common/throttler/throttling";
import { INVENTORY_ITEM_ENTITY, InventoryService } from "../services/inventory.service";
import {
  AdjustQuantityDto,
  CreateInventoryItemDto,
  CreateInventoryVariantDto,
  CreateStorageLocationDto,
  InventoryCategoryDto,
  RenameInventoryVariantDto,
  UpdateInventoryItemDto,
  UpdateStorageLocationDto,
} from "../dto/inventory.dto";
import { sendInventoryPhoto } from "./inventory.controller";

/**
 * The org whose inventory this is. A full-access login passes @AllowGroups with
 * no org bound: it must be refused here, never fall through to the BDE's scope,
 * which is null too.
 */
function orgOf(user: AuthenticatedUser): string {
  const orgId = effectiveOrgId(user);
  if (!orgId) throw new ForbiddenException("Choisis l'organisation pour laquelle tu agis.");
  return orgId;
}

/**
 * An A&C's own inventory (GENERAL-186): the BDE's model (items, formats,
 * locations, categories, photos, history) scoped to the session's org, with no
 * pôles and no reservations. Audience-split from the BDE controllers, which keep
 * refusing A&C accounts. The org comes from the session, never from the request.
 */
@ApiTags("inventory / my-org")
@ApiBearerAuth()
@Controller("my-org/inventory")
@AllowGroups(AuthGroup.AC_ACCOUNT)
@AcModule("inventory")
export class MyOrgInventoryController {
  constructor(private readonly inventory: InventoryService) {}

  // ── fixed segments first (the ParseUUIDPipe trap) ──

  @Get("options")
  @ApiOperation({ summary: "The org's locations and categories, for forms and filters" })
  options(@CurrentUser() user: AuthenticatedUser) {
    return this.inventory.options(orgOf(user));
  }

  @Get("items")
  @ApiOperation({ summary: "Every item of the org's inventory" })
  list(@CurrentUser() user: AuthenticatedUser) {
    return this.inventory.listItems(orgOf(user));
  }

  @Post("items")
  @Audit({ entityType: INVENTORY_ITEM_ENTITY })
  @ApiOperation({ summary: "Add an item" })
  create(@Body() dto: CreateInventoryItemDto, @CurrentUser() user: AuthenticatedUser) {
    return this.inventory.createItem(dto, user.sub, orgOf(user));
  }

  @Post("photos")
  @ThrottleUpload()
  @UseInterceptors(FileInterceptor("file", { limits: IMAGE_UPLOAD_LIMITS }))
  @ApiConsumes("multipart/form-data")
  @ApiOperation({ summary: "Upload an item photo; returns its URL to put on the item" })
  uploadPhoto(@UploadedFile() file: Express.Multer.File, @CurrentUser() user: AuthenticatedUser) {
    return this.inventory.uploadPhoto(file, orgOf(user));
  }

  @Get("photos/:filename")
  @ApiOperation({ summary: "Serve a photo of one of the org's items" })
  async photo(
    @Param("filename") filename: string,
    @CurrentUser() user: AuthenticatedUser,
    @Res() res: Response,
  ): Promise<void> {
    sendInventoryPhoto(await this.inventory.openPhoto(filename, orgOf(user)), filename, res);
  }

  @Get("bde-items")
  @ApiOperation({
    summary: "The BDE items shown to the A&Cs (GENERAL-187), read-only and reduced",
  })
  bdeItems(@CurrentUser() user: AuthenticatedUser) {
    orgOf(user); // a full-access login with no org bound is refused here too
    return this.inventory.listSharedWithAc();
  }

  @Get("locations")
  @ApiOperation({ summary: "The org's storage locations" })
  locations(@CurrentUser() user: AuthenticatedUser) {
    return this.inventory.listLocations(orgOf(user));
  }

  @Post("locations")
  @Audit({ entityType: "storage_location" })
  @ApiOperation({ summary: "Add a storage location" })
  createLocation(@Body() dto: CreateStorageLocationDto, @CurrentUser() user: AuthenticatedUser) {
    return this.inventory.createLocation(dto, orgOf(user));
  }

  @Get("categories")
  @ApiOperation({ summary: "The org's categories, by name" })
  categories(@CurrentUser() user: AuthenticatedUser) {
    return this.inventory.listCategories(orgOf(user));
  }

  @Post("categories")
  @Audit({ entityType: "inventory_category" })
  @ApiOperation({ summary: "Add a category" })
  createCategory(@Body() dto: InventoryCategoryDto, @CurrentUser() user: AuthenticatedUser) {
    return this.inventory.createCategory(dto.name, orgOf(user));
  }

  // ── parameterized last ──

  @Get("items/:id")
  @ApiOperation({ summary: "One item" })
  findOne(@Param("id", ParseUUIDPipe) id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.inventory.findItem(id, orgOf(user));
  }

  @Get("items/:id/history")
  @ApiOperation({ summary: "Who changed what on an item, oldest first" })
  history(@Param("id", ParseUUIDPipe) id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.inventory.history(id, orgOf(user));
  }

  @Patch("items/:id")
  @Audit({ entityType: INVENTORY_ITEM_ENTITY, idFrom: "param" })
  @ApiOperation({ summary: "Edit an item (not its stock, see the format routes)" })
  update(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() dto: UpdateInventoryItemDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.inventory.updateItem(id, dto, orgOf(user));
  }

  // No @Audit on the format routes: the service records old and new itself.
  @Post("items/:id/variants")
  @ApiOperation({ summary: "Add a format to an item" })
  addVariant(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() dto: CreateInventoryVariantDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.inventory.addVariant(id, dto, user.sub, orgOf(user));
  }

  @Patch("items/:id/variants/:variantId")
  @ApiOperation({ summary: "Rename a format" })
  renameVariant(
    @Param("id", ParseUUIDPipe) id: string,
    @Param("variantId", ParseUUIDPipe) variantId: string,
    @Body() dto: RenameInventoryVariantDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.inventory.renameVariant(id, variantId, dto.label, user.sub, orgOf(user));
  }

  @Post("items/:id/variants/:variantId/quantity")
  @ApiOperation({ summary: "Add to or remove from a format's quantity" })
  adjustVariant(
    @Param("id", ParseUUIDPipe) id: string,
    @Param("variantId", ParseUUIDPipe) variantId: string,
    @Body() dto: AdjustQuantityDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.inventory.adjustQuantity(id, variantId, dto.delta, user.sub, orgOf(user));
  }

  @Delete("items/:id/variants/:variantId")
  @ApiOperation({ summary: "Remove a format (soft delete), never the last one" })
  removeVariant(
    @Param("id", ParseUUIDPipe) id: string,
    @Param("variantId", ParseUUIDPipe) variantId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.inventory.removeVariant(id, variantId, user.sub, orgOf(user));
  }

  @Delete("items/:id")
  @Audit({ entityType: INVENTORY_ITEM_ENTITY, idFrom: "param" })
  @ApiOperation({ summary: "Remove an item (soft delete)" })
  remove(@Param("id", ParseUUIDPipe) id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.inventory.removeItem(id, orgOf(user));
  }

  @Patch("locations/:id")
  @Audit({ entityType: "storage_location", idFrom: "param" })
  @ApiOperation({ summary: "Rename a storage location" })
  updateLocation(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() dto: UpdateStorageLocationDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.inventory.updateLocation(id, dto, orgOf(user));
  }

  @Delete("locations/:id")
  @Audit({ entityType: "storage_location", idFrom: "param" })
  @ApiOperation({ summary: "Remove an empty storage location" })
  removeLocation(@Param("id", ParseUUIDPipe) id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.inventory.removeLocation(id, orgOf(user));
  }

  @Patch("categories/:id")
  @Audit({ entityType: "inventory_category", idFrom: "param" })
  @ApiOperation({ summary: "Rename a category" })
  renameCategory(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() dto: InventoryCategoryDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.inventory.renameCategory(id, dto.name, orgOf(user));
  }

  @Delete("categories/:id")
  @Audit({ entityType: "inventory_category", idFrom: "param" })
  @ApiOperation({ summary: "Delete a category; its items become uncategorised" })
  removeCategory(@Param("id", ParseUUIDPipe) id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.inventory.removeCategory(id, orgOf(user));
  }
}
