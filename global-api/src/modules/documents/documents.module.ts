import { Module } from "@nestjs/common";
import { ContentModule } from "@modules/application/content/content.module";
import { RostersModule } from "@modules/rosters/rosters.module";
import { SettingsModule } from "@modules/settings/settings.module";
import { StudentsModule } from "@modules/students/students.module";
import { MyOrgDocumentsController } from "./controllers/my-org-documents.controller";
import { MyOrgAssembliesController } from "./controllers/my-org-assemblies.controller";
import { MyOrgCharterController } from "./controllers/my-org-charter.controller";
import { MeMeetingsController } from "./controllers/me-meetings.controller";
import { AcDocumentsService } from "./services/ac-documents.service";
import { AcAssembliesService } from "./services/ac-assemblies.service";
import { AcAttendanceService } from "./services/ac-attendance.service";
import { AcQuorumRulesService } from "./services/ac-quorum-rules.service";
import { AcDocumentCategoriesService } from "./services/ac-document-categories.service";
import { AcChartersService } from "./services/ac-charters.service";
import { AcCharterStatusService } from "./services/ac-charter-status.service";
import { AcCharterTemplatesService } from "./services/ac-charter-templates.service";
import { AcCharterRemindersService } from "./services/ac-charter-reminders.service";
import { AcSetupService } from "./services/ac-setup.service";

/**
 * The A&C Documents module: an optional filing cabinet, and the one mandatory
 * thing in it.
 *
 * Owns every `ac_document*` and `ac_charter*` table. `ac_mandates` belongs to
 * the organizations domain instead, because a term of office is an org-lifecycle
 * fact the announced events, treasury and member-space work will want too; this
 * module only reads it.
 *
 * Controllers here are the A&C's own surfaces: `@AllowGroups` with AC_ACCOUNT
 * and NO `@RequireGrant`, scoped to the session's org. The BDE-facing
 * counterparts live under `modules/assos-clubs/documents`, where
 * `grant-coverage.spec.ts` pins them behind the `assos-clubs` grant. Both sets
 * go through the services exported here, so neither reaches the schema directly.
 */
@Module({
  // ContentModule for the fiche: "live" is the most recent APPROVED submission
  // per kind and org, a rule that belongs to the module owning it.
  // RostersModule for RostersService: the feuille de présence is the roster, and
  // the electorate a quorum is measured against comes from it. Rosters imports
  // nothing from here, so the arrow stays one-directional.
  // SettingsModule for the charter clocks, which are BDE-editable settings
  // rather than constants.
  imports: [ContentModule, RostersModule, SettingsModule, StudentsModule],
  providers: [
    AcDocumentsService,
    AcAssembliesService,
    AcAttendanceService,
    AcQuorumRulesService,
    AcDocumentCategoriesService,
    AcChartersService,
    AcCharterStatusService,
    AcCharterTemplatesService,
    AcCharterRemindersService,
    AcSetupService,
  ],
  controllers: [
    MyOrgDocumentsController,
    MyOrgAssembliesController,
    MyOrgCharterController,
    MeMeetingsController,
  ],
  exports: [
    AcDocumentsService,
    AcAssembliesService,
    AcAttendanceService,
    AcQuorumRulesService,
    AcDocumentCategoriesService,
    AcChartersService,
    AcCharterStatusService,
    AcCharterTemplatesService,
    AcCharterRemindersService,
    AcSetupService,
  ],
})
export class DocumentsModule {}
