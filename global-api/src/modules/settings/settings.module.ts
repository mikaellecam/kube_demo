import { Module } from "@nestjs/common";
import { CarteModule } from "@modules/carte/carte.module";
import { AppSettingsService } from "./services/app-settings.service";
import { LegalDocumentsService } from "./services/legal-documents.service";
import { AppSettingsPublicController } from "./controllers/app-settings-public.controller";
import { AppSettingsAdminController } from "./controllers/app-settings-admin.controller";
import { LegalDocumentsPublicController } from "./controllers/legal-documents-public.controller";
import { LegalDocumentsAdminController } from "./controllers/legal-documents-admin.controller";

/**
 * Imports CarteModule for CampusTilesService — a BDE-authored map viewport is
 * validated against the basemap's real extent so the pan clamp can never be
 * widened past the tiles.
 */
@Module({
  imports: [CarteModule],
  providers: [AppSettingsService, LegalDocumentsService],
  controllers: [
    AppSettingsPublicController,
    AppSettingsAdminController,
    LegalDocumentsPublicController,
    LegalDocumentsAdminController,
  ],
  exports: [AppSettingsService, LegalDocumentsService],
})
export class SettingsModule {}
