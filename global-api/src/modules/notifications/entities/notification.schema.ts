import { index, jsonb, pgEnum, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { baseColumns } from "@common/database/base-columns";
import { organizations } from "@modules/organizations/entities/organization.schema";
import { students } from "@modules/students/entities/student.schema";

/** What happened. Extensible as more in-app notifications are added. */
export const notificationTypeEnum = pgEnum("notification_type", [
  "AC_SUBMISSION_SUBMITTED",
  "AC_SUBMISSION_APPROVED",
  "AC_SUBMISSION_REJECTED",
  "EVENT_SUBMITTED",
  "EVENT_APPROVED",
  "EVENT_REJECTED",
  "EVENT_RESULT_CONFIRMED",
  "EVENT_RESULT_WAITLISTED",
  "EVENT_RESULT_REJECTED",
  "EVENT_PUBLISHED",
  "TREASURY_REQUEST_SUBMITTED",
  "TREASURY_REQUEST_APPROVED",
  "TREASURY_REQUEST_REJECTED",
  "ANNOUNCEMENT",
  "CHARTER_SUBMITTED",
  "CHARTER_VALIDATED",
  "CHARTER_REJECTED",
  "CHARTER_RESIGN_REQUIRED",
  "CHARTER_EXPIRING",
  "CHARTER_EXPIRED",
  "CHARTER_BLOCKED",
]);

/** Group audience for notifications not addressed to a single recipient. */
export const notificationAudienceEnum = pgEnum("notification_audience", [
  "APP_VALIDATORS",
  "EVENT_VALIDATORS",
  "TREASURY_VALIDATORS",
  "CHARTER_VALIDATORS",
]);

/**
 * In-DB notification feed (no push — surfaced in the dashboard + mobile). Each
 * row targets EXACTLY ONE of: an org recipient (`recipient_org_id`, read by that
 * A&C account), a single student (`recipient_student_id`, e.g. a shotgun result),
 * or a group audience (`audience`, e.g. the BDE app/event validators).
 */
export const notifications = pgTable(
  "notifications",
  {
    ...baseColumns,
    type: notificationTypeEnum("type").notNull(),
    recipientOrgId: uuid("recipient_org_id").references(() => organizations.id, {
      onDelete: "cascade",
    }),
    recipientStudentId: uuid("recipient_student_id").references(() => students.id, {
      onDelete: "cascade",
    }),
    audience: notificationAudienceEnum("audience"),
    title: text("title").notNull(),
    body: text("body").notNull(),
    data: jsonb("data").$type<Record<string, unknown>>(),
    readAt: timestamp("read_at", { withTimezone: true }),
  },
  (t) => ({
    idxOrg: index("notifications_recipient_org_idx").on(t.recipientOrgId),
    idxStudent: index("notifications_recipient_student_idx").on(t.recipientStudentId),
    idxAudience: index("notifications_audience_idx").on(t.audience),
  }),
);

export type Notification = typeof notifications.$inferSelect;
export type NewNotification = typeof notifications.$inferInsert;
