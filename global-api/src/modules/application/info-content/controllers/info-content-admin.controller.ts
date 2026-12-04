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
import { InfoContentService } from "../services/info-content.service";
import { ThrottleUpload } from "@common/throttler/throttling";
import {
  CreateInfoContentDto,
  InfoContentListQueryDto,
  ReorderInfoContentDto,
  UpdateInfoContentDto,
} from "../dto/info-content.dto";

/**
 * BDE authoring of the mobile menu's info sections (avantages, guides,
 * étudiants internationaux, chants). BDI + BDE staff; reads need the
 * `application` grant, writes need `application:write` (BDI bypasses both).
 * Immediate — no moderation pipeline.
 */
@ApiTags("application")
@ApiBearerAuth()
@Controller("application/info-content")
@AllowGroups(AuthGroup.BDI, AuthGroup.BDE_STAFF)
export class InfoContentAdminController {
  constructor(private readonly service: InfoContentService) {}

  @Get()
  @RequireGrant("application", GrantLevel.READ)
  @ApiOperation({ summary: "List a collection's items (incl. unpublished)" })
  list(@Query() query: InfoContentListQueryDto) {
    return this.service.listAdmin(query.collection);
  }

  @Post()
  @RequireGrant("application", GrantLevel.WRITE)
  @Audit({ entityType: "info_content_item" })
  @ApiOperation({ summary: "Create an info card" })
  create(@Body() dto: CreateInfoContentDto, @CurrentUser() user: AuthenticatedUser) {
    return this.service.create(dto, user.sub);
  }

  // Fixed segments declared before the :id routes (the ParseUUIDPipe trap).

  @Post("image")
  @ThrottleUpload()
  @RequireGrant("application", GrantLevel.WRITE)
  @UseInterceptors(FileInterceptor("file", { limits: IMAGE_UPLOAD_LIMITS }))
  @ApiConsumes("multipart/form-data")
  @ApiOperation({ summary: "Upload a cover image; returns its URL" })
  uploadImage(@UploadedFile() file: Express.Multer.File) {
    return this.service.uploadImage(file);
  }

  @Put("reorder")
  @RequireGrant("application", GrantLevel.WRITE)
  @Audit({ entityType: "info_content_item", action: "UPDATE", singleton: true })
  @ApiOperation({ summary: "Persist the card order for a collection" })
  reorder(@Body() dto: ReorderInfoContentDto) {
    return this.service.reorder(dto.collection, dto.orderedIds);
  }

  @Patch(":id")
  @RequireGrant("application", GrantLevel.WRITE)
  @Audit({ entityType: "info_content_item", idFrom: "param" })
  @ApiOperation({ summary: "Update an info card" })
  update(@Param("id", ParseUUIDPipe) id: string, @Body() dto: UpdateInfoContentDto) {
    return this.service.update(id, dto);
  }

  @Delete(":id")
  @RequireGrant("application", GrantLevel.WRITE)
  @HttpCode(204)
  @Audit({ entityType: "info_content_item", action: "DELETE", idFrom: "param" })
  @ApiOperation({ summary: "Delete an info card (soft delete)" })
  async remove(@Param("id", ParseUUIDPipe) id: string) {
    await this.service.remove(id);
  }
}
