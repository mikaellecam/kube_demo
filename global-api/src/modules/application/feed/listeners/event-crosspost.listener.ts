import { Injectable, Logger } from "@nestjs/common";
import { OnEvent } from "@nestjs/event-emitter";
import { EVENT_APPROVED, type EventModerationEventPayload } from "@common/events/events.events";
import { FeedService } from "../services/feed.service";

/**
 * When an event the owner opted to cross-post ("aussi publier dans le fil") is
 * approved, materialize an EVENT_ANNOUNCEMENT feed row. Lives in FeedModule so the
 * events module stays ignorant of the feed. Fire-and-forget with a mandatory
 * `.catch` — a feed hiccup must never fail the event approval.
 */
@Injectable()
export class FeedEventCrosspostListener {
  private readonly logger = new Logger(FeedEventCrosspostListener.name);

  constructor(private readonly feed: FeedService) {}

  @OnEvent(EVENT_APPROVED)
  onEventApproved(p: EventModerationEventPayload): void {
    if (!p.alsoPostToFeed) return;
    void this.feed
      .createEventAnnouncement(p)
      .catch((err) => this.logger.error("Feed cross-post failed", err as Error));
  }
}
