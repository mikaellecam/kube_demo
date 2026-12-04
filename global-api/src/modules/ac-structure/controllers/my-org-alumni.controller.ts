import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import { CurrentUser } from "@common/auth/decorators/current-user.decorator";
import { AllowGroups } from "@common/auth/decorators/groups.decorator";
import { AuthGroup, type AuthenticatedUser } from "@common/auth/types";
import { Audit } from "@common/audit/audit.decorator";
import { resolveTargetOrg } from "@modules/rosters/controllers/rosters.controller";
import { AcAlumniService } from "../services/ac-alumni.service";
import { RecordAlumnusDto } from "../dto/ac-structure.dto";
import { AcModule } from "@common/auth/decorators/ac-module.decorator";

/**
 * Former members.
 *
 * No `@AllowWhileCharterBlocked()` anywhere: moving somebody to the alumni list
 * is neither the exit from a charter block nor an obligation owed to a student,
 * and the passation batch (which is exempt) already covers the one case where a
 * blocked association genuinely has to record departures.
 */
@ApiTags("my-org")
@ApiBearerAuth()
@Controller("my-org/alumni")
@AllowGroups(AuthGroup.BDI, AuthGroup.AC_ACCOUNT)
@AcModule("organisation")
export class MyOrgAlumniController {
  constructor(private readonly alumni: AcAlumniService) {}

  @Get()
  @ApiOperation({ summary: "Former members who hold no live roster row this mandate" })
  list(@Query("orgId") orgIdQuery: string | undefined, @CurrentUser() user: AuthenticatedUser) {
    return this.alumni.list(resolveTargetOrg(user, orgIdQuery));
  }

  @Post()
  @Audit({ entityType: "ac_alumnus" })
  @ApiOperation({ summary: "Move somebody to the alumni list. Their roster row stays live." })
  record(
    @Query("orgId") orgIdQuery: string | undefined,
    @Body() dto: RecordAlumnusDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.alumni.recordFromMembership(
      resolveTargetOrg(user, orgIdQuery),
      dto.membershipId,
      dto.note,
      user.sub,
    );
  }

  @Delete(":id")
  @HttpCode(204)
  @Audit({ entityType: "ac_alumnus", action: "DELETE", idFrom: "param" })
  @ApiOperation({ summary: "Undo a mistake. Does not touch the roster." })
  async remove(
    @Param("id", ParseUUIDPipe) id: string,
    @Query("orgId") orgIdQuery: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    await this.alumni.remove(resolveTargetOrg(user, orgIdQuery), id);
  }
}
