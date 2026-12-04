import { Controller, Get } from "@nestjs/common";
import { ApiOperation, ApiTags } from "@nestjs/swagger";
import { Public } from "@common/auth/decorators/public.decorator";
import { AcDirectoryService } from "../services/ac-directory.service";

/**
 * The A&C fiches for bde.insahdf.fr, read once per site build (GENERAL-193).
 *
 * `@Public()` because the build runs with no secret. It is a separate route
 * rather than opening the student directory, which stays `@AllowStudents()`:
 * here a visitor gets only the fields of `PublicAcItem`, live content only.
 */
@ApiTags("public")
@Controller("public/assos-clubs")
export class AcPublicController {
  constructor(private readonly directory: AcDirectoryService) {}

  @Get()
  @Public()
  @ApiOperation({ summary: "Published A&C fiches for the public website build" })
  list() {
    return this.directory.listPublic();
  }
}
