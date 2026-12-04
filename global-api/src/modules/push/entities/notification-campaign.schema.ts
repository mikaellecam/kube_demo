import { integer, jsonb, pgEnum, pgTable, text } from "drizzle-orm/pg-core";
import { baseColumns } from "@common/database/base-columns";

export type AudienceKind = "all" | "cohort" | "event" | "org" | "pole" | "subscribers";

/**
 * Who a manual broadcast targets. `kind` selects which optional fields apply
 * (validated per-kind by the AudienceService). Stored on the campaign for
 * audit/replay; resolved to studentIds by the AudienceService.
 */
export interface AudienceSpec {
  kind: AudienceKind;
  filiereId?: string;
  promotion?: string;
  eventId?: string;
  statuses?: string[];
  orgId?: string;
  poleId?: string;
}

export const campaignStatusEnum = pgEnum("notification_campaign_status", [
  "PENDING",
  "SENT",
  "PARTIAL",
  "FAILED",
]);

/**
 * One manual notification broadcast — the history/audit record for staff sends
 * (distinct from the automatic transactional pushes). `category` is the seam for
 * future per-user notification preferences (the resolver will later intersect an
 * audience with opt-ins for a given category).
 */
export const notificationCampaigns = pgTable("notification_campaigns", {
  ...baseColumns,
  createdByUserId: text("created_by_user_id").notNull(),
  /** A&C scoping / event-owner context for the send. */
  effectiveOrgId: text("effective_org_id"),
  category: text("category").notNull().default("announcement"),
  title: text("title").notNull(),
  body: text("body").notNull(),
  audienceSpec: jsonb("audience_spec").$type<AudienceSpec>().notNull(),
  data: jsonb("data").$type<Record<string, unknown>>(),
  recipientCount: integer("recipient_count").notNull().default(0),
  pushSentCount: integer("push_sent_count").notNull().default(0),
  pushFailedCount: integer("push_failed_count").notNull().default(0),
  status: campaignStatusEnum("status").notNull().default("PENDING"),
});

export type NotificationCampaign = typeof notificationCampaigns.$inferSelect;
export type NewNotificationCampaign = typeof notificationCampaigns.$inferInsert;
