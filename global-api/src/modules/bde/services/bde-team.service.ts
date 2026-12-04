import { Injectable } from "@nestjs/common";
import { MandateService } from "@common/mandate/mandate.service";
import { BdePolesService } from "./bde-poles.service";
import { BdePoleMembersService } from "./bde-pole-members.service";
import { BdePoleListStatus } from "../dto/bde-pole.dto";
import { type BdeTeamDto } from "../dto/bde-team.dto";

/**
 * Read model for the "Découvre l'équipe BDE" app screen: the active pôles
 * (bureau first) each enriched with their team photo and the members assigned
 * for the current BDE mandate (name + role). Owns no table — it composes
 * BdePolesService (pôles + photo) and BdePoleMembersService (members), per the
 * module-ownership rule. Photo authoring goes through BdePolesService.
 */
@Injectable()
export class BdeTeamService {
  constructor(
    private readonly poles: BdePolesService,
    private readonly members: BdePoleMembersService,
    private readonly mandate: MandateService,
  ) {}

  /**
   * @param includeEmpty when false, drop pôles with no member this mandate
   *        (the public app feed); the dashboard editor passes true so a pôle
   *        can get a photo before its roster is filled.
   */
  async getTeam(includeEmpty: boolean): Promise<BdeTeamDto[]> {
    const mandateYear = this.mandate.currentBdeMandate();
    const poles = await this.poles.list(BdePoleListStatus.ACTIVE); // bureau first, then name
    const teams = await Promise.all(
      poles.map(async (pole) => {
        const members = await this.members.list(pole.id, mandateYear);
        return {
          id: pole.id,
          name: pole.name,
          slug: pole.slug,
          isBureau: pole.isBureau,
          photoUrl: pole.photoUrl,
          mandateYear,
          members: members.map((m) => ({
            id: m.id,
            firstName: m.student.firstName,
            lastName: m.student.lastName,
            role: m.role.name,
            roleSort: m.role.sortOrder,
          })),
        } satisfies BdeTeamDto;
      }),
    );
    return includeEmpty ? teams : teams.filter((t) => t.members.length > 0);
  }
}
