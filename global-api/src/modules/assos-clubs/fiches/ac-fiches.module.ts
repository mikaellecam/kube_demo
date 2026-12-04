import { Module } from "@nestjs/common";
import { ContentModule } from "@modules/application/content/content.module";
import { AcFichesAdminController } from "./controllers/ac-fiches-admin.controller";
import { AcSubmissionsController } from "./controllers/ac-submissions.controller";

/**
 * BDE-side fiche administration and the submission review queue. Owns no tables:
 * `app_submissions` stays with modules/application/content, whose
 * `AppSubmissionsService` these controllers call.
 */
@Module({
  imports: [ContentModule],
  controllers: [AcFichesAdminController, AcSubmissionsController],
})
export class AcFichesModule {}
