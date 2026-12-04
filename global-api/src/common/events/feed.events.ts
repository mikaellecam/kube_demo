/**
 * Feed-domain event constants + payload contracts.
 *
 * `FeedService` emits `FEED_POST_PUBLISHED` when a post becomes visible AND is
 * attributed to an A&C org (never for BDE umbrella posts, never for
 * EVENT_ANNOUNCEMENT cross-posts — the event's own EVENT_APPROVED fan-out already
 * notified subscribers). The notifications + push modules each declare an
 * `@OnEvent(FEED_POST_PUBLISHED)` listener that fans out to the org's followers,
 * mirroring the EVENT_APPROVED wiring.
 */

export const FEED_POST_PUBLISHED = "feed.post.published" as const;

/** An A&C feed post went live — notify the org's followers. */
export interface FeedPostPublishedPayload {
  postId: string;
  /** Non-null: only A&C-authored posts fan out (BDE umbrella posts do not). */
  authorOrgId: string;
  /** Resolved at emit time for the notification body. */
  authorOrgName: string | null;
  title: string;
}
