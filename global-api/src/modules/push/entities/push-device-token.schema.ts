import { index, pgEnum, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { baseColumns } from "@common/database/base-columns";
import { user } from "@common/auth/entities/user.schema";
import { students } from "@modules/students/entities/student.schema";

export const pushPlatformEnum = pgEnum("push_platform", ["IOS", "ANDROID"]);

/**
 * An Expo push token for one device. Keyed by the better-auth `userId` (always
 * available from the session) with the resolved `studentId` for student-targeted
 * sends. One user can have several devices (one row each). `token` is unique —
 * the upsert conflict target on re-registration.
 *
 * `disabledAt` is set when Expo reports `DeviceNotRegistered` (stale token,
 * pruned automatically); `deletedAt` (soft-delete) is set on explicit logout.
 */
export const pushDeviceTokens = pgTable(
  "push_device_tokens",
  {
    ...baseColumns,
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    studentId: uuid("student_id").references(() => students.id, { onDelete: "cascade" }),
    token: text("token").notNull(),
    platform: pushPlatformEnum("platform").notNull(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).defaultNow().notNull(),
    disabledAt: timestamp("disabled_at", { withTimezone: true }),
  },
  (t) => ({
    uniqToken: uniqueIndex("push_device_tokens_token_uniq").on(t.token),
    idxUser: index("push_device_tokens_user_idx").on(t.userId),
    idxStudent: index("push_device_tokens_student_idx").on(t.studentId),
  }),
);

export type PushDeviceToken = typeof pushDeviceTokens.$inferSelect;
export type NewPushDeviceToken = typeof pushDeviceTokens.$inferInsert;
