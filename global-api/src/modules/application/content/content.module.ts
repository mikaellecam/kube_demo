import { Module } from "@nestjs/common";
import { OrganizationsModule } from "@modules/organizations/organizations.module";
import { AppSubmissionsService } from "./services/app-submissions.service";
import { AcDirectoryService } from "./services/ac-directory.service";
import { FicheController } from "./controllers/fiche.controller";
import { AcDirectoryController } from "./controllers/ac-directory.controller";
import { AcLogoController } from "./controllers/ac-logo.controller";
import { AcPublicController } from "./controllers/ac-public.controller";

/**
 * A&C app content + its moderation pipeline (the generic `app_submissions`):
 * A&C authoring (own-org), BDE review/validation, and the student-facing
 * directory serving the latest APPROVED content. Imports OrganizationsModule
 * for org identity + the base directory list.
 */
@Module({
  imports: [OrganizationsModule],
  providers: [AppSubmissionsService, AcDirectoryService],
  controllers: [FicheController, AcDirectoryController, AcLogoController, AcPublicController],
  exports: [AppSubmissionsService],
})
export class ContentModule {}
