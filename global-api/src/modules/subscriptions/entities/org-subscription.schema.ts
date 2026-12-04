import { index, pgTable, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { relations } from "drizzle-orm";
import { baseColumns } from "@common/database/base-columns";
import { students } from "@modules/students/entities/student.schema";
import { organizations } from "@modules/organizations/entities/organization.schema";

/**
 * A student's opt-in to be notified about a specific A&C's events. A live row
 * (`deletedAt` NULL) = subscribed; unsubscribe soft-deletes it and re-subscribe
 * restores the same row (unique on studentId+orgId, upserted — mirrors
 * `push_device_tokens`). Deliberately NOT `org_memberships`: that table is the
 * mandate-scoped roster/officer role tied to cotisants; this is a flat, persistent
 * notification preference with no role/financial meaning.
 */
export const orgSubscriptions = pgTable(
  "org_subscriptions",
  {
    ...baseColumns,
    studentId: uuid("student_id")
      .notNull()
      .references(() => students.id, { onDelete: "cascade" }),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
  },
  (t) => ({
    uniqStudentOrg: uniqueIndex("org_subscriptions_student_org_uniq").on(t.studentId, t.orgId),
    idxOrg: index("org_subscriptions_org_idx").on(t.orgId),
    idxStudent: index("org_subscriptions_student_idx").on(t.studentId),
  }),
);

export const orgSubscriptionsRelations = relations(orgSubscriptions, ({ one }) => ({
  student: one(students, {
    fields: [orgSubscriptions.studentId],
    references: [students.id],
  }),
  org: one(organizations, {
    fields: [orgSubscriptions.orgId],
    references: [organizations.id],
  }),
}));

export type OrgSubscription = typeof orgSubscriptions.$inferSelect;
export type NewOrgSubscription = typeof orgSubscriptions.$inferInsert;
