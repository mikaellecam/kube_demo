import { Injectable } from "@nestjs/common";
import { OnEvent } from "@nestjs/event-emitter";
import { FEED_POST_PUBLISHED, type FeedPostPublishedPayload } from "@common/events/feed.events";
import { NotificationsService } from "../services/notifications.service";
import { SubscriptionsService } from "@modules/subscriptions/services/subscriptions.service";

/**
 * Turns a published A&C feed post into in-app notifications: the author org learns
 * its post is live, and every student who follows that org gets it in their feed
 * (push is sent separately by the push module's FeedSubscriptionsPushListener).
 * Only fires for A&C posts — BDE umbrella posts and event cross-posts never emit.
 */
@Injectable()
export class FeedNotificationListener {
  constructor(
    private readonly notifications: NotificationsService,
    private readonly subscriptions: SubscriptionsService,
  ) {}

  @OnEvent(FEED_POST_PUBLISHED)
  async onPublished(p: FeedPostPublishedPayload): Promise<void> {
    // The author org learns its post is live…
    await this.notifications.create({
      type: "ANNOUNCEMENT",
      recipientOrgId: p.authorOrgId,
      title: "Publication en ligne",
      body: `« ${p.title} » est maintenant visible dans le fil d'actualité.`,
      data: { feedPostId: p.postId },
    });

    // …and every student who follows that org gets it in their feed.
    const subscriberIds = await this.subscriptions.listSubscriberStudentIds(p.authorOrgId);
    if (subscriberIds.length > 0) {
      const orgName = p.authorOrgName ?? "Une association";
      await this.notifications.createMany(
        subscriberIds.map((studentId) => ({
          type: "ANNOUNCEMENT" as const,
          recipientStudentId: studentId,
          title: "Nouvelle publication",
          body: `${orgName} a publié « ${p.title} ».`,
          data: { feedPostId: p.postId, authorOrgId: p.authorOrgId },
        })),
      );
    }
  }
}
