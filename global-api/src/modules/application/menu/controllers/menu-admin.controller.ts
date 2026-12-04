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
import { MenuService } from "../services/menu.service";
import {
  AppMenuListQueryDto,
  CreateAppMenuItemDto,
  ReorderAppMenuDto,
  UpdateAppMenuItemDto,
} from "../dto/app-menu.dto";

/**
 * BDE authoring of the mobile app's entry points (services hub tiles, Profil
 * rows). BDI + BDE staff; reads need the `application` grant, writes need
 * `application:write` (BDI bypasses both). Immediate, no moderation.
 */
@ApiTags("application")
@ApiBearerAuth()
@Controller("application/menu")
@AllowGroups(AuthGroup.BDI, AuthGroup.BDE_STAFF)
export class MenuAdminController {
  constructor(private readonly service: MenuService) {}

  @Get()
  @RequireGrant("application", GrantLevel.READ)
  @ApiOperation({ summary: "List one screen's entries (incl. hidden)" })
  list(@Query() query: AppMenuListQueryDto) {
    return this.service.listAdmin(query.screen);
  }

  @Post()
  @RequireGrant("application", GrantLevel.WRITE)
  @Audit({ entityType: "app_menu_item" })
  @ApiOperation({ summary: "Create a menu entry" })
  create(@Body() dto: CreateAppMenuItemDto, @CurrentUser() user: AuthenticatedUser) {
    return this.service.create(dto, user.sub);
  }

  // Fixed segments declared before the :id routes (the ParseUUIDPipe trap).

  @Put("reorder")
  @RequireGrant("application", GrantLevel.WRITE)
  @Audit({ entityType: "app_menu_item", action: "UPDATE", singleton: true })
  @ApiOperation({ summary: "Persist the entry order for a screen" })
  reorder(@Body() dto: ReorderAppMenuDto) {
    return this.service.reorder(dto.screen, dto.orderedIds);
  }

  @Patch(":id")
  @RequireGrant("application", GrantLevel.WRITE)
  @Audit({ entityType: "app_menu_item", idFrom: "param" })
  @ApiOperation({ summary: "Update a menu entry" })
  update(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() dto: UpdateAppMenuItemDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.update(id, dto, user.sub);
  }

  @Delete(":id")
  @RequireGrant("application", GrantLevel.WRITE)
  @HttpCode(204)
  @Audit({ entityType: "app_menu_item", action: "DELETE", idFrom: "param" })
  @ApiOperation({ summary: "Delete a menu entry (soft delete)" })
  async remove(@Param("id", ParseUUIDPipe) id: string) {
    await this.service.remove(id);
  }
}
