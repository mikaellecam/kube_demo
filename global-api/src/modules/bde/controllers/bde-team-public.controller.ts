import { Controller, Get } from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import { AllowStudents } from "@common/auth/decorators/allow-students.decorator";
import { BdeTeamService } from "../services/bde-team.service";

/**
 * Student-facing "Découvre l'équipe BDE" feed: the active pôles (bureau first)
 * with their team photo + the current-mandate members (name + role). Read-only;
 * pôles with no member this mandate are omitted.
 */
@ApiTags("application")
@ApiBearerAuth()
@Controller("application/team")
export class BdeTeamPublicController {
  constructor(private readonly team: BdeTeamService) {}

  @Get()
  @AllowStudents()
  @ApiOperation({ summary: "List the BDE teams (pôles + members + photo) for the app" })
  list() {
    return this.team.getTeam(false);
  }
}
