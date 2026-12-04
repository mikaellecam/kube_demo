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
} from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import { AllowGroups } from "@common/auth/decorators/groups.decorator";
import { RequireGrant } from "@common/auth/decorators/grant.decorator";
import { CurrentUser } from "@common/auth/decorators/current-user.decorator";
import { AuthGroup, GrantLevel, type AuthenticatedUser } from "@common/auth/types";
import { Audit } from "@common/audit/audit.decorator";
import { ContactsService } from "../services/contacts.service";
import {
  ContactEntriesQueryDto,
  CreateContactCategoryDto,
  CreateContactEntryDto,
  ReorderContactCategoriesDto,
  ReorderContactEntriesDto,
  UpdateContactCategoryDto,
  UpdateContactEntryDto,
} from "../dto/contacts.dto";

/**
 * BDE authoring of the "À qui m'adresser ?" directory (categories + entries).
 * BDI + BDE staff; reads need the `application` grant, writes `application:write`
 * (BDI bypasses both). Immediate — no moderation pipeline. Fixed segments are
 * declared before the `:id` routes (the ParseUUIDPipe trap).
 */
@ApiTags("application")
@ApiBearerAuth()
@Controller("application/contacts-admin")
@AllowGroups(AuthGroup.BDI, AuthGroup.BDE_STAFF)
export class ContactsAdminController {
  constructor(private readonly service: ContactsService) {}

  // ── categories ─────────────────────────────────────────────────────────────

  @Get("categories")
  @RequireGrant("application", GrantLevel.READ)
  @ApiOperation({ summary: "List all categories" })
  listCategories() {
    return this.service.listCategories();
  }

  @Post("categories")
  @RequireGrant("application", GrantLevel.WRITE)
  @Audit({ entityType: "contact_category" })
  @ApiOperation({ summary: "Create a category" })
  createCategory(@Body() dto: CreateContactCategoryDto, @CurrentUser() user: AuthenticatedUser) {
    return this.service.createCategory(dto, user.sub);
  }

  @Put("categories/reorder")
  @RequireGrant("application", GrantLevel.WRITE)
  @Audit({ entityType: "contact_category", action: "UPDATE", singleton: true })
  @ApiOperation({ summary: "Persist the category order" })
  reorderCategories(@Body() dto: ReorderContactCategoriesDto) {
    return this.service.reorderCategories(dto.orderedIds);
  }

  @Patch("categories/:id")
  @RequireGrant("application", GrantLevel.WRITE)
  @Audit({ entityType: "contact_category", idFrom: "param" })
  @ApiOperation({ summary: "Update a category" })
  updateCategory(@Param("id", ParseUUIDPipe) id: string, @Body() dto: UpdateContactCategoryDto) {
    return this.service.updateCategory(id, dto);
  }

  @Delete("categories/:id")
  @RequireGrant("application", GrantLevel.WRITE)
  @HttpCode(204)
  @Audit({ entityType: "contact_category", action: "DELETE", idFrom: "param" })
  @ApiOperation({ summary: "Delete a category and its entries (soft delete)" })
  async removeCategory(@Param("id", ParseUUIDPipe) id: string) {
    await this.service.removeCategory(id);
  }

  // ── entries ──────────────────────────────────────────────────────────────────

  @Get("entries")
  @RequireGrant("application", GrantLevel.READ)
  @ApiOperation({ summary: "List a category's entries" })
  listEntries(@Query() query: ContactEntriesQueryDto) {
    return this.service.listEntries(query.categoryId);
  }

  @Post("entries")
  @RequireGrant("application", GrantLevel.WRITE)
  @Audit({ entityType: "contact_entry" })
  @ApiOperation({ summary: "Create an entry" })
  createEntry(@Body() dto: CreateContactEntryDto, @CurrentUser() user: AuthenticatedUser) {
    return this.service.createEntry(dto, user.sub);
  }

  @Put("entries/reorder")
  @RequireGrant("application", GrantLevel.WRITE)
  @Audit({ entityType: "contact_entry", action: "UPDATE", singleton: true })
  @ApiOperation({ summary: "Persist an entry order within a category" })
  reorderEntries(@Body() dto: ReorderContactEntriesDto) {
    return this.service.reorderEntries(dto.categoryId, dto.orderedIds);
  }

  @Patch("entries/:id")
  @RequireGrant("application", GrantLevel.WRITE)
  @Audit({ entityType: "contact_entry", idFrom: "param" })
  @ApiOperation({ summary: "Update an entry" })
  updateEntry(@Param("id", ParseUUIDPipe) id: string, @Body() dto: UpdateContactEntryDto) {
    return this.service.updateEntry(id, dto);
  }

  @Delete("entries/:id")
  @RequireGrant("application", GrantLevel.WRITE)
  @HttpCode(204)
  @Audit({ entityType: "contact_entry", action: "DELETE", idFrom: "param" })
  @ApiOperation({ summary: "Delete an entry (soft delete)" })
  async removeEntry(@Param("id", ParseUUIDPipe) id: string) {
    await this.service.removeEntry(id);
  }
}
