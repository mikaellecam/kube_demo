import { Global, Module } from "@nestjs/common";
import { BdeModule } from "@modules/bde/bde.module";
import { EventsModule } from "@modules/events/events.module";
import { InventoryService } from "./services/inventory.service";
import { InventoryAccessService } from "./services/inventory-access.service";
import { InventoryAccessGuard } from "./guards/inventory-access.guard";
import { InventoryController } from "./controllers/inventory.controller";
import { InventoryLocationsController } from "./controllers/inventory-locations.controller";
import { InventoryReservationsService } from "./services/inventory-reservations.service";
import { InventoryReservationsController } from "./controllers/inventory-reservations.controller";
import { InventoryCategoriesController } from "./controllers/inventory-categories.controller";
import { MyOrgInventoryController } from "./controllers/my-org-inventory.controller";

/**
 * The BDE inventory (GENERAL-117) and each A&C's own (GENERAL-186). Global so GET /api/me can surface
 * InventoryAccessService's answer, the same predicate the guard enforces.
 * StudentsService, PermissionsService, FilesService and AuditService come from
 * global modules.
 */
@Global()
@Module({
  imports: [BdeModule, EventsModule],
  providers: [
    InventoryService,
    InventoryReservationsService,
    InventoryAccessService,
    InventoryAccessGuard,
  ],
  controllers: [
    InventoryController,
    InventoryLocationsController,
    InventoryReservationsController,
    InventoryCategoriesController,
    MyOrgInventoryController,
  ],
  exports: [InventoryAccessService],
})
export class InventoryModule {}
