import { Module } from "@nestjs/common";
import { OrganizationsModule } from "@modules/organizations/organizations.module";
import { BdeModule } from "@modules/bde/bde.module";
import { ReportsModule } from "@modules/treasury/reports/reports.module";
import { EventsService } from "./services/events.service";
import { RegistrationsService } from "./services/registrations.service";
import { EventCheckInsService } from "./services/event-check-ins.service";
import { EventAccessService } from "./services/event-access.service";
import { EventProjectsService } from "./services/event-projects.service";
import { EventProjectTasksService } from "./services/event-project-tasks.service";
import { EventProjectDocumentsService } from "./services/event-project-documents.service";
import { EventDocumentTemplatesService } from "./services/event-document-templates.service";
import { EventChecklistService } from "./services/event-checklist.service";
import { EventProjectBlocksService } from "./services/event-project-blocks.service";
import { EventProjectShiftsService } from "./services/event-project-shifts.service";
import { EventVendorsService } from "./services/event-vendors.service";
import { EventVendorDealsService } from "./services/event-vendor-deals.service";
import { EventProjectBudgetService } from "./services/event-project-budget.service";
import { EventProjectCopyService } from "./services/event-project-copy.service";
import { EventProjectBilanService } from "./services/event-project-bilan.service";
import { EventsController } from "./controllers/events.controller";
import { EventRosterController } from "./controllers/event-roster.controller";
import { EventsModerationController } from "./controllers/events-moderation.controller";
import { EventsPublicController } from "./controllers/events-public.controller";
import { EventsImagesController } from "./controllers/events-images.controller";
import { EventProjectsController } from "./controllers/event-projects.controller";
import { EventProjectTypesController } from "./controllers/event-project-types.controller";
import { EventProjectTasksController } from "./controllers/event-project-tasks.controller";
import { EventProjectDocumentsController } from "./controllers/event-project-documents.controller";
import { EventDocumentTemplatesController } from "./controllers/event-document-templates.controller";
import { EventCharacteristicsController } from "./controllers/event-characteristics.controller";
import { EventChecklistItemsController } from "./controllers/event-checklist-items.controller";
import { EventProjectBlocksController } from "./controllers/event-project-blocks.controller";
import { EventProjectShiftsController } from "./controllers/event-project-shifts.controller";
import { EventVendorsController } from "./controllers/event-vendors.controller";
import { EventVendorDealsController } from "./controllers/event-vendor-deals.controller";
import { EventProjectBudgetController } from "./controllers/event-project-budget.controller";

/**
 * Events domain — the unified Event object + sealed-FCFS registrations.
 *
 * Imports OrganizationsModule for `OrganizationsService` (org names) and
 * `SpendingEntitiesService` (the treasury EVENT entity linked on approval), and
 * BdeModule for `BdePoleMembersService` (who sits in the organising pôle, and
 * who may be named responsable of an event project), and ReportsModule for
 * `BilanService` (a project budget's actuals, read-only).
 * `StudentsService` is injected directly (StudentsModule is @Global). Emits
 * domain events consumed by the notifications module's events listener.
 */
@Module({
  imports: [OrganizationsModule, BdeModule, ReportsModule],
  providers: [
    EventsService,
    RegistrationsService,
    EventCheckInsService,
    EventAccessService,
    EventProjectsService,
    EventProjectTasksService,
    EventProjectDocumentsService,
    EventDocumentTemplatesService,
    EventChecklistService,
    EventProjectBlocksService,
    EventProjectShiftsService,
    EventVendorsService,
    EventVendorDealsService,
    EventProjectBudgetService,
    EventProjectCopyService,
    EventProjectBilanService,
  ],
  controllers: [
    EventsController,
    EventRosterController,
    EventsModerationController,
    EventsPublicController,
    EventsImagesController,
    EventProjectsController,
    EventProjectTypesController,
    EventProjectTasksController,
    EventProjectDocumentsController,
    EventDocumentTemplatesController,
    EventCharacteristicsController,
    EventChecklistItemsController,
    EventProjectBlocksController,
    EventProjectShiftsController,
    EventVendorsController,
    EventVendorDealsController,
    EventProjectBudgetController,
  ],
  // RegistrationsService + EventCheckInsService are exported for the member-card
  // module's event-door scanner (eligibility + attendance check-in).
  exports: [EventsService, RegistrationsService, EventCheckInsService],
})
export class EventsModule {}
