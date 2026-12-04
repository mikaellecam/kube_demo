import { index, pgEnum, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { relations, sql } from "drizzle-orm";
import { baseColumns } from "@common/database/base-columns";
import { organizations } from "@modules/organizations/entities/organization.schema";
import { events } from "@modules/events/entities/event.schema";

/**
 * What a feed post is — the meaningful axis is a general post vs. an event:
 *  - ARTICLE            → a general "Actus" post authored by an A&C or the BDE
 *                         (recaps, news, communications not tied to an event).
 *  - EVENT_ANNOUNCEMENT → a cross-post created (silently) when an event owner
 *                         opts to "aussi publier dans le fil". Denormalizes the
 *                         event's title/cover and links back via `event_id`; its
 *                         card deep-links to the event, not to a feed detail.
 */
export const feedPostKindEnum = pgEnum("feed_post_kind", ["ARTICLE", "EVENT_ANNOUNCEMENT"]);

/**
 * BDE moderation lifecycle — the gate on whether a post is visible to students.
 * Mirrors `event_moderation_status`. A&C posts go DRAFT → APPROVED when the org
 * publishes (PENDING/REJECTED only from before GENERAL-110 dropped the review);
 * BDE/BDI posts are inserted already APPROVED (instant).
 * Visibility ⇔ `moderation_status = 'APPROVED' AND deleted_at IS NULL`.
 */
export const feedPostStatusEnum = pgEnum("feed_post_status", [
  "DRAFT",
  "PENDING",
  "APPROVED",
  "REJECTED",
]);

/**
 * A single item in the global "Actus" news feed. Unlike `app_submissions` (one
 * open working copy per org), the feed is a stream: an org has many independent
 * posts, so this mirrors the `events` shape — many immutable published rows, each
 * with its own moderation status and `published_at` sort key.
 *
 * `author_org_id` NULL ⇒ authored by the BDE umbrella. `pinned_at` non-null ⇒
 * BDE-pinned (floats to the top of the timeline). `pushed_at` is an idempotency
 * marker so edits / re-approvals never re-notify followers.
 */
export const feedPosts = pgTable(
  "feed_posts",
  {
    ...baseColumns,
    kind: feedPostKindEnum("kind").notNull().default("ARTICLE"),
    /** Author org / A&C. NULL = the BDE umbrella. */
    authorOrgId: uuid("author_org_id").references(() => organizations.id, { onDelete: "restrict" }),
    /** Set for EVENT_ANNOUNCEMENT cross-posts; the card links to this event. */
    eventId: uuid("event_id").references(() => events.id, { onDelete: "set null" }),
    title: text("title").notNull(),
    /** Markdown body. */
    body: text("body").notNull().default(""),
    /** Optional cover image (relative `/api/feed/images/...` URL). */
    coverImageUrl: text("cover_image_url"),
    moderationStatus: feedPostStatusEnum("moderation_status").notNull().default("DRAFT"),
    /** Non-null ⇔ pinned by the BDE; also the pin sort key. */
    pinnedAt: timestamp("pinned_at", { withTimezone: true }),
    /** Set when the follower fan-out fired — guards against re-notifying. */
    pushedAt: timestamp("pushed_at", { withTimezone: true }),
    submittedBy: text("submitted_by"),
    submittedAt: timestamp("submitted_at", { withTimezone: true }),
    reviewedBy: text("reviewed_by"),
    reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
    rejectionReason: text("rejection_reason"),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    createdBy: text("created_by").notNull(),
  },
  (t) => ({
    // The hot public query: visible posts, pins first then newest.
    idxTimeline: index("feed_posts_timeline_idx").on(t.moderationStatus, t.pinnedAt, t.publishedAt),
    idxAuthor: index("feed_posts_author_idx").on(t.authorOrgId),
    idxModeration: index("feed_posts_moderation_idx").on(t.moderationStatus),
    // At most one live announcement per event (also the cross-post idempotency guard).
    oneAnnouncementPerEvent: uniqueIndex("feed_posts_event_uniq")
      .on(t.eventId)
      .where(sql`"kind" = 'EVENT_ANNOUNCEMENT' and "deleted_at" is null`),
  }),
);

export const feedPostsRelations = relations(feedPosts, ({ one }) => ({
  authorOrg: one(organizations, {
    fields: [feedPosts.authorOrgId],
    references: [organizations.id],
  }),
  event: one(events, {
    fields: [feedPosts.eventId],
    references: [events.id],
  }),
}));

export type FeedPost = typeof feedPosts.$inferSelect;
export type NewFeedPost = typeof feedPosts.$inferInsert;
