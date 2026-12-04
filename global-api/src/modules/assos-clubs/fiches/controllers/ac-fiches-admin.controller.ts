import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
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
import { AppSubmissionsService } from "@modules/application/content/services/app-submissions.service";
import {
  AcDetailPayloadDto,
  AcProfilePayloadDto,
} from "@modules/application/content/dto/app-submission.dto";

/**
 * BDE-side management of every A&C's fiche ("Fiches appli"). A `PUT` publishes a
 * section directly, with no draft → submit → approve round trip: the BDE is the
 * content authority and is often filling a club's fiche in on its behalf.
 *
 * Was BDI-only at /application/ac-profiles; now any BDE staffer holding
 * assos-clubs WRITE. The A&C's own authoring surface is untouched and still
 * lives at /application/fiche.
 */
@ApiTags("assos-clubs")
@ApiBearerAuth()
@Controller("assos-clubs/fiches")
@AllowGroups(AuthGroup.BDI, AuthGroup.BDE_STAFF)
export class AcFichesAdminController {
  constructor(private readonly submissions: AppSubmissionsService) {}

  @Get()
  @RequireGrant("assos-clubs", GrantLevel.READ)
  @ApiOperation({ summary: "List every A&C with its card status" })
  list() {
    return this.submissions.listAcProfilesAdmin();
  }

  // Fixed segment before the parameterised routes: a @Post(":orgId/…") added
  // later would otherwise swallow "image" via ParseUUIDPipe and 400 with no body.
  @Post("image")
  @RequireGrant("assos-clubs", GrantLevel.WRITE)
  @ThrottleUpload()
  @UseInterceptors(FileInterceptor("file", { limits: IMAGE_UPLOAD_LIMITS }))
  @ApiConsumes("multipart/form-data")
  @ApiOperation({ summary: "Upload an image (logo or carousel); returns its URL" })
  uploadImage(@UploadedFile() file: Express.Multer.File) {
    return this.submissions.uploadAcImage(file);
  }

  @Get(":orgId")
  @RequireGrant("assos-clubs", GrantLevel.READ)
  @ApiOperation({
    summary:
      "One A&C's fiche state (card + detail): live content, working draft, last rejection. " +
      "The BDE-side read of what /application/fiche/mine returns to the club itself.",
  })
  ficheState(@Param("orgId", ParseUUIDPipe) orgId: string) {
    return this.submissions.getFicheState(orgId);
  }

  @Put(":orgId/card")
  @RequireGrant("assos-clubs", GrantLevel.WRITE)
  @Audit({ entityType: "app_submission" })
  @ApiOperation({ summary: "Publish an A&C's card directly" })
  setCard(
    @Param("orgId", ParseUUIDPipe) orgId: string,
    @Body() dto: AcProfilePayloadDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.submissions.adminSetFiche(
      orgId,
      "AC_PROFILE",
      {
        logoUrl: dto.logoUrl ?? null,
        shortDescription: dto.shortDescription ?? null,
        links: dto.links ?? [],
      },
      user.sub,
    );
  }

  @Put(":orgId/detail")
  @RequireGrant("assos-clubs", GrantLevel.WRITE)
  @Audit({ entityType: "app_submission" })
  @ApiOperation({ summary: "Publish an A&C's detail page directly" })
  setDetail(
    @Param("orgId", ParseUUIDPipe) orgId: string,
    @Body() dto: AcDetailPayloadDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.submissions.adminSetFiche(
      orgId,
      "AC_DETAIL",
      { images: dto.images ?? [], mainText: dto.mainText ?? "", coverUrl: dto.coverUrl ?? null },
      user.sub,
    );
  }
}
