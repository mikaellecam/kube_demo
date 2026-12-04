import { Global, Module } from "@nestjs/common";
import { OrganizationsModule } from "@modules/organizations/organizations.module";
import { ContentModule } from "@modules/application/content/content.module";
import { AcStructureModule } from "@modules/ac-structure/ac-structure.module";
import { AcAccessService } from "./services/ac-access.service";
import { MyOrgAccessController } from "./controllers/my-org-access.controller";

/**
 * Per-person A&C dashboard access (`ac_access`).
 *
 * @Global() because the consumers sit in common/auth: SessionGuard resolves an
 * acting request through `canActFor`, MeController lists the caller's orgs, and
 * ActingOrgController switches the acting org. The BDE-side admin controller lives in
 * modules/assos-clubs, per the audience-split rule.
 *
 * Imports OrganizationsModule for AcMandatesService (the officers-only rule),
 * ContentModule for the org logos listed in /api/me, and AcStructureModule so the
 * BDE bootstrap can seat the président it names in the organigramme.
 * StudentsService, OrgMembershipsService and MailService are global.
 */
@Global()
@Module({
  imports: [OrganizationsModule, ContentModule, AcStructureModule],
  providers: [AcAccessService],
  controllers: [MyOrgAccessController],
  exports: [AcAccessService],
})
export class AcAccessModule {}
