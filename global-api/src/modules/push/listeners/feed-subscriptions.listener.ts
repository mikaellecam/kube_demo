import { Injectable, Logger } from "@nestjs/common";
import { OnEvent } from "@nestjs/event-emitter";
import { FEED_POST_PUBLISHED, type FeedPostPublishedPayload } from "@common/events/feed.events";
import { SubscriptionsService } from "@modules/subscriptions/services/subscriptions.service";
import { PushSenderService } from "../services/push-sender.service";

/**
 * Pushes "new post from an org you follow" to A&C subscribers when a feed post is
 * published, in parallel with the in-DB `FeedNotificationListener`. Fire-and-forget
 * so it never blocks the approve response. Not category-gated — following the org
 * is itself the opt-in, mirroring the EVENT_APPROVED push fan-out.
 */
@Injectable()
export class FeedSubscriptionsPushListener {
  private readonly logger = new Logger(FeedSubscriptionsPushListener.name);

  constructor(
    private readonly subscriptions: SubscriptionsService,
    private readonly pushSender: PushSenderService,
  ) {}

  @OnEvent(FEED_POST_PUBLISHED)
  onPublished(p: FeedPostPublishedPayload): void {
    void this.deliver(p).catch((err) => this.logger.error("Feed push failed", err as Error));
  }

  private async deliver(p: FeedPostPublishedPayload): Promise<void> {
    const subscriberIds = await this.subscriptions.listSubscriberStudentIds(p.authorOrgId);
    if (subscriberIds.length === 0) return;
    const orgName = p.authorOrgName ?? "Une association";
    await this.pushSender.sendToStudents(subscriberIds, {
      title: "Nouvelle publication",
      body: `${orgName} · ${p.title}`,
      data: { feedPostId: p.postId },
    });
  }
}
