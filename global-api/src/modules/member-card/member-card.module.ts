import { Module } from "@nestjs/common";
import { EcoleModule } from "@modules/ecole/ecole.module";
import { EventsModule } from "@modules/events/events.module";
import { MemberCardTokenService } from "./services/member-card-token.service";
import { MemberCardService } from "./services/member-card.service";
import { MemberCardController } from "./controllers/member-card.controller";
import { MemberCardRateGuard } from "./member-card-rate.guard";

/**
 * Member card — the rotating-QR student card + the BDE-staff scanner.
 *
 * Imports EcoleModule (FilieresService) and EventsModule (RegistrationsService +
 * EventCheckInsService for the event-door scan). StudentsService, CotisantsService,
 * OrgMembershipsService and MandateService are injected directly (their modules are
 * @Global). Owns no tables — attendance lives in the events module's event_check_ins.
 */
@Module({
  imports: [EcoleModule, EventsModule],
  providers: [MemberCardTokenService, MemberCardService, MemberCardRateGuard],
  controllers: [MemberCardController],
})
export class MemberCardModule {}
