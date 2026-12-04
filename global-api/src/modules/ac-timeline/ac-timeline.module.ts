import { Module } from "@nestjs/common";
import { DocumentsModule } from "@modules/documents/documents.module";
import { EventsModule } from "@modules/events/events.module";
import { AcTimelineService } from "./services/ac-timeline.service";
import { MyOrgTimelineController } from "./controllers/my-org-timeline.controller";

/**
 * Merges an A&C's internal meetings with its own platform events for display.
 *
 * Owns no table. It exists as its own module, rather than as a method on
 * `DocumentsModule`, so that the filing cabinet never has to depend on the
 * events domain: the dependency runs Timeline -> {Documents, Events} and both
 * arrows point away from it. If events ever needs to read meetings, that must go
 * through @nestjs/event-emitter, or a cycle appears from the other side.
 */
@Module({
  imports: [DocumentsModule, EventsModule],
  providers: [AcTimelineService],
  controllers: [MyOrgTimelineController],
})
export class AcTimelineModule {}
