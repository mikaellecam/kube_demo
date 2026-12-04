import { Module } from "@nestjs/common";
import { OrganizationsModule } from "@modules/organizations/organizations.module";
import { AcStructureService } from "./services/ac-structure.service";
import { AcMemberRolesService } from "./services/ac-member-roles.service";
import { AcAlumniService } from "./services/ac-alumni.service";
import { AcPassationService } from "./services/ac-passation.service";
import { AcMandateYearsService } from "./services/ac-mandate-years.service";
import { MyOrgStructureController } from "./controllers/my-org-structure.controller";
import { MyOrgRosterStructureController } from "./controllers/my-org-roster-structure.controller";
import { MyOrgAlumniController } from "./controllers/my-org-alumni.controller";

/**
 * The A&C roster structure: `ac_roles`, `ac_poles`, `ac_member_roles` and
 * `ac_alumni`.
 *
 * Imports OrganizationsModule for AcMandatesService, and the dependency runs one
 * way only. OrganizationsService seeds a new club's catalogue by EMITTING
 * `organizations.organization.created` rather than calling back here, which is
 * what keeps the two modules from forming a cycle (see
 * common/events/organization.events.ts for the consequence).
 *
 * `org_memberships` stays owned by modules/memberships; everything here that
 * touches a roster row goes through OrgMembershipsService, supplied globally.
 */
@Module({
  imports: [OrganizationsModule],
  providers: [
    AcStructureService,
    AcMemberRolesService,
    AcAlumniService,
    AcPassationService,
    AcMandateYearsService,
  ],
  controllers: [MyOrgStructureController, MyOrgRosterStructureController, MyOrgAlumniController],
  exports: [AcStructureService, AcMemberRolesService, AcAlumniService, AcMandateYearsService],
})
export class AcStructureModule {}
