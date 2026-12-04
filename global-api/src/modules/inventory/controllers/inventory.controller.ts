import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Res,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import { ApiBearerAuth, ApiConsumes, ApiOperation, ApiTags } from "@nestjs/swagger";
import type { Response } from "express";
import type { ReadStream } from "node:fs";
import { AllowGroups } from "@common/auth/decorators/groups.decorator";
import { AllowStudents } from "@common/auth/decorators/allow-students.decorator";
import { CurrentUser } from "@common/auth/decorators/current-user.decorator";
import { AuthGroup, type AuthenticatedUser } from "@common/auth/types";
import { Audit } from "@common/audit/audit.decorator";
import { IMAGE_UPLOAD_LIMITS } from "@common/files/upload-limits";
import { ThrottleUpload } from "@common/throttler/throttling";
import { InventoryAccessGuard } from "../guards/inventory-access.guard";
import { BDE_SCOPE, INVENTORY_ITEM_ENTITY, InventoryService } from "../services/inventory.service";
import {
  AdjustQuantityDto,
  CreateInventoryItemDto,
  CreateInventoryVariantDto,
  RenameInventoryVariantDto,
  UpdateInventoryItemDto,
} from "../dto/inventory.dto";

const CONTENT_TYPE_BY_EXT: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
};

/** Streams an inventory photo, for this controller and the A&C one. */
export function sendInventoryPhoto(stream: ReadStream, filename: string, res: Response): void {
  const ext = filename.slice(filename.lastIndexOf(".")).toLowerCase();
  res.setHeader("Content-Type", CONTENT_TYPE_BY_EXT[ext] ?? "application/octet-stream");
  // Without this a browser may sniff past the declared type and execute an
  // upload as HTML on this origin.
  res.setHeader("X-Content-Type-Options", "nosniff");
  // Private, unlike team photos: a photo list of the container is a shopping list.
  res.setHeader("Cache-Control", "private, max-age=86400");
  stream.pipe(res);
}

/**
 * The BDE inventory (GENERAL-117), for the dashboard and the mobile app.
 *
 * Students are admitted because a BDE member's phone is signed in with their
 * student login; InventoryAccessGuard then decides from the PERSON (read: BDE
 * member, write: `inventory` WRITE grant). A&C accounts are left out of the
 * groups and refused by the guard as well.
 */
@ApiTags("inventory")
@ApiBearerAuth()
@AllowGroups(AuthGroup.BDI, AuthGroup.BDE_STAFF, AuthGroup.STUDENTS)
@AllowStudents()
@UseGuards(InventoryAccessGuard)
@Controller("inventory")
export class InventoryController {
  constructor(private readonly inventory: InventoryService) {}

  // ── fixed segments first (the ParseUUIDPipe trap) ──

  @Get("options")
  @ApiOperation({ summary: "Storage locations, pôles and categories for forms and filters" })
  options() {
    return this.inventory.options(BDE_SCOPE);
  }

  @Get("items")
  @ApiOperation({ summary: "Every item in the inventory" })
  list() {
    return this.inventory.listItems(BDE_SCOPE);
  }

  @Post("items")
  @Audit({ entityType: INVENTORY_ITEM_ENTITY })
  @ApiOperation({ summary: "Add an item" })
  create(@Body() dto: CreateInventoryItemDto, @CurrentUser() user: AuthenticatedUser) {
    return this.inventory.createItem(dto, user.sub, BDE_SCOPE);
  }

  @Post("photos")
  @ThrottleUpload()
  @UseInterceptors(FileInterceptor("file", { limits: IMAGE_UPLOAD_LIMITS }))
  @ApiConsumes("multipart/form-data")
  @ApiOperation({ summary: "Upload an item photo; returns its URL to put on the item" })
  uploadPhoto(@UploadedFile() file: Express.Multer.File) {
    return this.inventory.uploadPhoto(file, BDE_SCOPE);
  }

  @Get("photos/:filename")
  @ApiOperation({ summary: "Serve an item photo (inventory readers only)" })
  async photo(@Param("filename") filename: string, @Res() res: Response): Promise<void> {
    sendInventoryPhoto(await this.inventory.openPhoto(filename, BDE_SCOPE), filename, res);
  }

  // ── parameterized last ──

  @Get("items/:id")
  @ApiOperation({ summary: "One item" })
  findOne(@Param("id", ParseUUIDPipe) id: string) {
    return this.inventory.findItem(id, BDE_SCOPE);
  }

  @Get("items/:id/history")
  @ApiOperation({ summary: "Who changed what on an item, oldest first" })
  history(@Param("id", ParseUUIDPipe) id: string) {
    return this.inventory.history(id, BDE_SCOPE);
  }

  @Patch("items/:id")
  @Audit({ entityType: INVENTORY_ITEM_ENTITY, idFrom: "param" })
  @ApiOperation({ summary: "Edit an item (not its quantity, see POST :id/quantity)" })
  update(@Param("id", ParseUUIDPipe) id: string, @Body() dto: UpdateInventoryItemDto) {
    return this.inventory.updateItem(id, dto, BDE_SCOPE);
  }

  // No @Audit on the quantity and format routes: the service records old and
  // new itself, the interceptor would only see the request body.
  @Post("items/:id/quantity")
  @ApiOperation({
    summary: "Add to or remove from the quantity of an item with a single format",
    description: "For app builds made before formats; refused on an item with several.",
  })
  adjust(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() dto: AdjustQuantityDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.inventory.adjustQuantity(id, null, dto.delta, user.sub, BDE_SCOPE);
  }

  @Post("items/:id/variants")
  @ApiOperation({ summary: "Add a format to an item" })
  addVariant(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() dto: CreateInventoryVariantDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.inventory.addVariant(id, dto, user.sub, BDE_SCOPE);
  }

  @Patch("items/:id/variants/:variantId")
  @ApiOperation({ summary: "Rename a format" })
  renameVariant(
    @Param("id", ParseUUIDPipe) id: string,
    @Param("variantId", ParseUUIDPipe) variantId: string,
    @Body() dto: RenameInventoryVariantDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.inventory.renameVariant(id, variantId, dto.label, user.sub, BDE_SCOPE);
  }

  @Post("items/:id/variants/:variantId/quantity")
  @ApiOperation({ summary: "Add to or remove from a format's quantity" })
  adjustVariant(
    @Param("id", ParseUUIDPipe) id: string,
    @Param("variantId", ParseUUIDPipe) variantId: string,
    @Body() dto: AdjustQuantityDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.inventory.adjustQuantity(id, variantId, dto.delta, user.sub, BDE_SCOPE);
  }

  @Delete("items/:id/variants/:variantId")
  @ApiOperation({ summary: "Remove a format (soft delete), never the last one" })
  removeVariant(
    @Param("id", ParseUUIDPipe) id: string,
    @Param("variantId", ParseUUIDPipe) variantId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.inventory.removeVariant(id, variantId, user.sub, BDE_SCOPE);
  }

  @Delete("items/:id")
  @Audit({ entityType: INVENTORY_ITEM_ENTITY, idFrom: "param" })
  @ApiOperation({ summary: "Remove an item (soft delete)" })
  remove(@Param("id", ParseUUIDPipe) id: string) {
    return this.inventory.removeItem(id, BDE_SCOPE);
  }
}
