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
  UploadedFile,
  UseInterceptors,
} from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import { ApiBearerAuth, ApiConsumes, ApiOperation, ApiTags } from "@nestjs/swagger";
import { IMAGE_UPLOAD_LIMITS } from "@common/files/upload-limits";
import { AllowGroups } from "@common/auth/decorators/groups.decorator";
import { RequireGrant } from "@common/auth/decorators/grant.decorator";
import { CurrentUser } from "@common/auth/decorators/current-user.decorator";
import { AuthGroup, GrantLevel, type AuthenticatedUser } from "@common/auth/types";
import { Audit } from "@common/audit/audit.decorator";
import { ThrottleUpload } from "@common/throttler/throttling";
import { PartnersService } from "../services/partners.service";
import {
  CreatePartnerDto,
  ReorderPartnersDto,
  SetPartnerCategoriesDto,
  UpdatePartnerDto,
} from "../dto/partner.dto";

/**
 * BDE management of brand partnerships. Open to BDI + BDE staff; reads need the
 * `partenaires` grant, writes need `partenaires:write` (BDI and the bureau
 * full-access tier bypass both). The grant is deliberately its own module rather
 * than a slice of `application`, so the pôle partenariats can be given these
 * pages and nothing else.
 *
 * There is no `restore` here on purpose: a partner is soft-deleted with no way
 * back through the API, exactly as info-content is. `isPublished` is the
 * reversible knob, and an archived partner frees its name for a re-signing.
 */
@ApiTags("partners")
@ApiBearerAuth()
@Controller("application/partners-admin")
@AllowGroups(AuthGroup.BDI, AuthGroup.BDE_STAFF)
export class PartnersAdminController {
  constructor(private readonly partners: PartnersService) {}

  @Get()
  @RequireGrant("partenaires", GrantLevel.READ)
  @ApiOperation({ summary: "List all partners (admin; includes drafts)" })
  list() {
    return this.partners.listAdmin();
  }

  @Post()
  @RequireGrant("partenaires", GrantLevel.WRITE)
  @Audit({ entityType: "partner" })
  @ApiOperation({ summary: "Create a partner" })
  create(@Body() dto: CreatePartnerDto, @CurrentUser() user: AuthenticatedUser) {
    return this.partners.create(dto, user.sub);
  }

  // Fixed segments declared before the `:id` routes (the ParseUUIDPipe trap).

  @Post("image")
  @ThrottleUpload()
  @RequireGrant("partenaires", GrantLevel.WRITE)
  @UseInterceptors(FileInterceptor("file", { limits: IMAGE_UPLOAD_LIMITS }))
  @ApiConsumes("multipart/form-data")
  @ApiOperation({ summary: "Upload a partner logo; returns its URL" })
  uploadImage(@UploadedFile() file: Express.Multer.File) {
    return this.partners.uploadImage(file);
  }

  @Put("reorder")
  @RequireGrant("partenaires", GrantLevel.WRITE)
  @Audit({ entityType: "partner", action: "UPDATE", singleton: true })
  @ApiOperation({ summary: "Persist a new partner order" })
  reorder(@Body() dto: ReorderPartnersDto) {
    return this.partners.reorder(dto.orderedIds);
  }

  @Patch(":id")
  @RequireGrant("partenaires", GrantLevel.WRITE)
  @Audit({ entityType: "partner", idFrom: "param" })
  @ApiOperation({ summary: "Update a partner (including its offers)" })
  update(@Param("id", ParseUUIDPipe) id: string, @Body() dto: UpdatePartnerDto) {
    return this.partners.update(id, dto);
  }

  @Put(":id/categories")
  @RequireGrant("partenaires", GrantLevel.WRITE)
  @Audit({ entityType: "partner", action: "UPDATE", idFrom: "param" })
  @ApiOperation({ summary: "Replace a partner's categories (max 3)" })
  setCategories(@Param("id", ParseUUIDPipe) id: string, @Body() dto: SetPartnerCategoriesDto) {
    return this.partners.setCategories(id, dto.categoryIds);
  }

  @Delete(":id")
  @RequireGrant("partenaires", GrantLevel.WRITE)
  @HttpCode(204)
  @Audit({ entityType: "partner", action: "DELETE", idFrom: "param" })
  @ApiOperation({ summary: "Archive a partner (soft delete)" })
  async archive(@Param("id", ParseUUIDPipe) id: string) {
    await this.partners.remove(id);
  }
}
