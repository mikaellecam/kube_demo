import { Global, Module } from "@nestjs/common";
import { SignalementService } from "./services/signalement.service";
import { SignalementController } from "./controllers/signalement.controller";

/** Student signalements / problem reports (in-DB ticketing). Global so
 *  MeController can inject the service for the student-facing
 *  POST /api/me/problem-reports. */
@Global()
@Module({
  providers: [SignalementService],
  controllers: [SignalementController],
  exports: [SignalementService],
})
export class SignalementModule {}
