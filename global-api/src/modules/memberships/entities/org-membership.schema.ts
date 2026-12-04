import { index, pgTable, text, timestamp, unique, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { organizations } from "@modules/organizations/entities/organization.schema";
import { students } from "@modules/students/entities/student.schema";
import { user } from "@common/auth/entities/user.schema";

/**
 * Replaces the legacy `org_members` table. A roster row for a student in an
 * organization, scoped to a mandate year.
 *
 * BDE participation lives here only for named officer roles ("trésorier du
 * BDE", etc.) — *not* for the yearly cotisation, which is its own ledger
 * (`cotisants`) keyed by `(studentId, mandateYear)` and independent from
 * roster membership.
 *
 * The `mandateYear` is stored as the same `"YYYY-YYYY"` string regardless of
 * which calendar applies; the org's type tells callers whether it's BDE
 * (Feb→Feb) or A&C (May→May). See `MandateService` for resolution helpers.
 */
export const orgMemberships = pgTable(
  "org_memberships",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    studentId: uuid("student_id")
      .notNull()
      .references(() => students.id, { onDelete: "cascade" }),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    mandateYear: text("mandate_year").notNull(),
    roleInOrg: text("role_in_org"),
    createdBy: text("created_by").references(() => user.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
  },
  (t) => ({
    // Partial, not plain. A non-partial unique lets an ARCHIVED row keep
    // reserving its (student, org, mandate) slot forever, so a member who was
    // removed, or moved to alumni, could never be added back for that mandate:
    // the create path 409s and there is no unarchive on the service. Same
    // lesson, and the same fix, as the student archive lockout (migration 0054).
    uniqStudentOrgMandate: uniqueIndex("org_memberships_student_org_mandate_uniq")
      .on(t.studentId, t.orgId, t.mandateYear)
      .where(sql`"archived_at" IS NULL`),
    // Trivially satisfied (id is the PK). Exists only as the target of
    // ac_member_roles' composite FK, which is what stops a role assignment from
    // drifting away from its membership's org and mandate.
    uniqIdOrgMandate: unique("org_memberships_id_org_mandate_uniq").on(
      t.id,
      t.orgId,
      t.mandateYear,
    ),
    idxOrgMandate: index("org_memberships_org_mandate_idx").on(t.orgId, t.mandateYear),
    idxStudent: index("org_memberships_student_idx").on(t.studentId),
  }),
);

export type OrgMembership = typeof orgMemberships.$inferSelect;
export type NewOrgMembership = typeof orgMemberships.$inferInsert;
