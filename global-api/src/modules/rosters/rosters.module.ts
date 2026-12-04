import { Module } from "@nestjs/common";
import { OrganizationsModule } from "@modules/organizations/organizations.module";
import { RostersService } from "./services/rosters.service";
import { RostersController } from "./controllers/rosters.controller";

/**
 * Rosters delegates student resolution to StudentResolverService and the
 * `org_memberships` row mechanics to OrgMembershipsService — both supplied
 * by the corresponding @Global() modules.
 */
@Module({
  // For `AcMandatesService`: a member cannot be filed under a term the org has
  // never recorded, and this is where that is enforced for both callers, the
  // A&C's own roster and the BDE's admin view.
  imports: [OrganizationsModule],
  providers: [RostersService],
  controllers: [RostersController],
  exports: [RostersService],
})
export class RostersModule {}
