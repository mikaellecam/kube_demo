import { Module } from "@nestjs/common";
import { ColocsService } from "./services/colocs.service";
import { ColocOffersService } from "./services/coloc-offers.service";
import { ColocTransfersService } from "./services/coloc-transfers.service";
import { ColocsController } from "./controllers/colocs.controller";
import { ColocsAdminController } from "./controllers/colocs-admin.controller";
import { ColocLogoController } from "./controllers/coloc-logo.controller";

/**
 * Student-declared colocations (GENERAL-140): requested from the app, validated
 * by the BDE, shown on a Colocs page and, if the owner allows, on the carte.
 * Offers (GENERAL-142) and ownership transfers (GENERAL-143) hang off a coloc.
 * StudentsService and FilesService come from global modules.
 */
@Module({
  providers: [ColocsService, ColocOffersService, ColocTransfersService],
  controllers: [ColocsController, ColocsAdminController, ColocLogoController],
})
export class ColocsModule {}
