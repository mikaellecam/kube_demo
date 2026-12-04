import {
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  UploadedFile,
  UseInterceptors,
} from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import { TEAM_PHOTO_UPLOAD_LIMITS } from "@common/files/upload-limits";
import { ApiBearerAuth, ApiConsumes, ApiOperation, ApiTags } from "@nestjs/swagger";
import { AllowGroups } from "@common/auth/decorators/groups.decorator";
import { RequireGrant } from "@common/auth/decorators/grant.decorator";
import { AuthGroup, GrantLevel } from "@common/auth/types";
import { Audit } from "@common/audit/audit.decorator";
import { BdeTeamService } from "../services/bde-team.service";
import { BdePolesService } from "../services/bde-poles.service";
import { ThrottleUpload } from "@common/throttler/throttling";

/**
 * BDE-staff authoring of team photos for the "Découvre l'équipe BDE" app screen.
 * The roster itself (pôles + members) is managed by BDI in /bde/poles; here the
 * app-content team (the `application` grant) only attaches a photo per pôle.
 * BDI bypasses the grant.
 */
@ApiTags("application")
@ApiBearerAuth()
@Controller("application/team-admin")
@AllowGroups(AuthGroup.BDI, AuthGroup.BDE_STAFF)
export class BdeTeamAdminController {
  constructor(
    private readonly team: BdeTeamService,
    private readonly poles: BdePolesService,
  ) {}

  @Get()
  @RequireGrant("application", GrantLevel.READ)
  @ApiOperation({ summary: "List all active pôles with members + team photo (incl. empty)" })
  list() {
    return this.team.getTeam(true);
  }

  @Post(":id/photo")
  @ThrottleUpload()
  @RequireGrant("application", GrantLevel.WRITE)
  @UseInterceptors(FileInterceptor("file", { limits: TEAM_PHOTO_UPLOAD_LIMITS }))
  @ApiConsumes("multipart/form-data")
  @Audit({ entityType: "bde_pole", action: "UPDATE", idFrom: "param" })
  @ApiOperation({ summary: "Upload + set a pôle's team photo" })
  async setPhoto(
    @Param("id", ParseUUIDPipe) id: string,
    @UploadedFile() file: Express.Multer.File,
  ) {
    const { url } = await this.poles.uploadPhoto(file);
    return this.poles.setPhoto(id, url);
  }

  @Delete(":id/photo")
  @RequireGrant("application", GrantLevel.WRITE)
  @Audit({ entityType: "bde_pole", action: "UPDATE", idFrom: "param" })
  @ApiOperation({ summary: "Remove a pôle's team photo" })
  removePhoto(@Param("id", ParseUUIDPipe) id: string) {
    return this.poles.setPhoto(id, null);
  }
}
