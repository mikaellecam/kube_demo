import { Module } from "@nestjs/common";
import { TreasuryNotesService } from "./services/treasury-notes.service";
import { TreasuryNotesController } from "./controllers/treasury-notes.controller";

/** The treasurers' notes board (GENERAL-205). Internal: nothing else reads it. */
@Module({
  providers: [TreasuryNotesService],
  controllers: [TreasuryNotesController],
})
export class TreasuryNotesModule {}
