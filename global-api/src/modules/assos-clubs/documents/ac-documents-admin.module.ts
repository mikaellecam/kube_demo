import { Module } from "@nestjs/common";
import { DocumentsModule } from "@modules/documents/documents.module";
import { OrganizationsModule } from "@modules/organizations/organizations.module";
import { SettingsModule } from "@modules/settings/settings.module";
import { AcChartersAdminController } from "./controllers/ac-charters-admin.controller";
import { AcCharterTemplatesAdminController } from "./controllers/ac-charter-templates-admin.controller";
import { AcDocumentsAdminController } from "./controllers/ac-documents-admin.controller";
import { AcMandatesAdminController } from "./controllers/ac-mandates-admin.controller";

/**
 * The BDE-side surfaces of the Documents module.
 *
 * Controllers only: every table stays owned by the module that declared it, and
 * these reach it through the exported services. They live under assos-clubs
 * rather than beside their services so `grant-coverage.spec.ts` covers them,
 * which is the only thing that keeps a future edit from quietly dropping a grant
 * and leaving these routes open to every BDE login holding none.
 */
@Module({
  imports: [DocumentsModule, OrganizationsModule, SettingsModule],
  controllers: [
    AcChartersAdminController,
    AcCharterTemplatesAdminController,
    AcDocumentsAdminController,
    AcMandatesAdminController,
  ],
})
export class AcDocumentsAdminModule {}
