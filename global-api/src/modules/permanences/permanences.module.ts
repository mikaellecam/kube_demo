import { Module } from "@nestjs/common";
import { PermanencesController } from "./controllers/permanences.controller";
import { PermanencesService } from "./services/permanences.service";

/**
 * Encaissements at an event permanence: the stand side only.
 *
 * Imports nothing. It reads `events` for a title and a spending entity id, which
 * is a join rather than a write, and it never touches the ledger.
 *
 * Exported so the transactions module can read a closed session's payments and
 * stamp it imported. That direction is deliberate and one-way: this module must
 * NOT import the treasury module back, or the graph cycles.
 *
 * Not `@Global`. `CotisantsModule` is, which is how `CotisationPaidListener`
 * injects `CotisantsService` without an import, and that trick is exactly what
 * makes the wiring invisible until `boot:check` runs.
 */
@Module({
  providers: [PermanencesService],
  controllers: [PermanencesController],
  exports: [PermanencesService],
})
export class PermanencesModule {}
