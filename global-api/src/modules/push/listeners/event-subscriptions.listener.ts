import { Injectable, Logger } from "@nestjs/common";
import { OnEvent } from "@nestjs/event-emitter";
import { EVENT_APPROVED, type EventModerationEventPayload } from "@common/events/events.events";
import { SubscriptionsService } from "@modules/subscriptions/services/subscriptions.service";
import { PushSenderService } from "../services/push-sender.service";

/**
 * Pushes "new event from an org you follow" to A&C subscribers when an event is
 * approved (goes live), in parallel with the in-DB `EventsNotificationListener`.
 * Fire-and-forget so it never blocks the approve response (emit is synchronous).
 * A&C event pushes are NOT category-gated — the subscription is itself the opt-in.
 */
@Injectable()
export class EventSubscriptionsPushListener {
  private readonly logger = new Logger(EventSubscriptionsPushListener.name);

  constructor(
    private readonly subscriptions: SubscriptionsService,
    private readonly pushSender: PushSenderService,
  ) {}

  @OnEvent(EVENT_APPROVED)
  onApproved(p: EventModerationEventPayload): void {
    void this.deliver(p).catch((err) =>
      this.logger.error("Subscription push failed", err as Error),
    );
  }

  private async deliver(p: EventModerationEventPayload): Promise<void> {
    const subscriberIds = await this.subscriptions.listSubscriberStudentIds(p.ownerOrgId);
    if (subscriberIds.length === 0) return;
    const orgName = p.ownerOrgName ?? "Une association";
    await this.pushSender.sendToStudents(subscriberIds, {
      title: "Nouvel événement",
      body: `${orgName} · ${p.eventTitle}`,
      data: { eventId: p.eventId },
    });
  }
}
