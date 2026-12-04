import { boolean, index, pgEnum, pgTable, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { baseColumns } from "@common/database/base-columns";
import { students } from "@modules/students/entities/student.schema";

/**
 * The global notification-category toggles a student manages (onboarding +
 * settings). Each category is ON by default — absence of a row means "enabled".
 * A row with `enabled = false` mutes that category's PUSH for the student; the
 * in-app notification feed still records the notification. The default lives in
 * `NotificationPreferencesService`, not the column.
 */
export const notificationCategoryEnum = pgEnum("notification_category", [
  "BDE_ANNOUNCEMENTS",
  "SHOTGUNS",
]);

export const notificationPreferences = pgTable(
  "notification_preferences",
  {
    ...baseColumns,
    studentId: uuid("student_id")
      .notNull()
      .references(() => students.id, { onDelete: "cascade" }),
    category: notificationCategoryEnum("category").notNull(),
    enabled: boolean("enabled").notNull(),
  },
  (t) => ({
    uniqStudentCategory: uniqueIndex("notification_preferences_student_category_uniq").on(
      t.studentId,
      t.category,
    ),
    idxStudent: index("notification_preferences_student_idx").on(t.studentId),
  }),
);

export type NotificationPreference = typeof notificationPreferences.$inferSelect;
export type NewNotificationPreference = typeof notificationPreferences.$inferInsert;
