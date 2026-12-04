import { Controller, Get, Param } from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiParam, ApiTags } from "@nestjs/swagger";
import { AllowStudents } from "@common/auth/decorators/allow-students.decorator";
import { AcDirectoryService } from "../services/ac-directory.service";

/**
 * Student-facing directory of associations & clubs, powering the mobile
 * "Assos & Clubs" page. Read-only: active CLUB/ASSOCIATION orgs enriched with
 * their latest APPROVED profile content.
 */
@ApiTags("associations-and-clubs")
@ApiBearerAuth()
@Controller("associations-and-clubs")
export class AcDirectoryController {
  constructor(private readonly directory: AcDirectoryService) {}

  @Get()
  @AllowStudents()
  @ApiOperation({ summary: "List associations & clubs for the mobile directory" })
  list() {
    return this.directory.list();
  }

  // Parameterized route last: fixed `@Get()` above must win the match.
  @Get(":idOrSlug")
  @AllowStudents()
  @ApiOperation({ summary: "Get one association/club detail page (mobile)" })
  @ApiParam({ name: "idOrSlug", description: "Organization id (uuid) or slug" })
  detail(@Param("idOrSlug") idOrSlug: string) {
    return this.directory.detail(idOrSlug);
  }
}
