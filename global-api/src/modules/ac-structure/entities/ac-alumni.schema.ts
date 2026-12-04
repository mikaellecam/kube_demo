import { date, index, pgTable, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { baseColumns } from "@common/database/base-columns";
import { organizations } from "@modules/organizations/entities/organization.schema";
import { students } from "@modules/students/entities/student.schema";
import { user } from "@common/auth/entities/user.schema";

/**
 * Somebody who was in the organization and left, most likely still in school.
 *
 * NOT mandate-scoped: leaving is one fact about a person and an org, so someone
 * who leaves, comes back and leaves again UPDATES this row in place
 * (`lastMandateYear` moves) rather than gaining a second one. Without that, the
 * second passation batch would 409 against the partial unique below.
 *
 * Creating a new roster row for a returning member does NOT delete this row:
 * having left in 2026 stays true. The alumni list is instead derived as "has a
 * live row here AND holds no live membership in the org's current mandate", so a
 * returning member simply drops off it and nothing is destroyed.
 *
 * `note` is free text about an identified person, so this table is part of the
 * GDPR purge in AccountDeletionService alongside org_memberships.
 */
export const acAlumni = pgTable(
  "ac_alumni",
  {
    ...baseColumns,
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    studentId: uuid("student_id")
      .notNull()
      .references(() => students.id, { onDelete: "cascade" }),
    /** The day they were recorded as having left. */
    since: date("since").notNull(),
    /** The last mandate they were part of, for the "parti après ..." label. */
    lastMandateYear: text("last_mandate_year"),
    note: text("note"),
    recordedBy: text("recorded_by").references(() => user.id, { onDelete: "set null" }),
  },
  (t) => ({
    uniqOrgStudent: uniqueIndex("ac_alumni_org_student_uniq")
      .on(t.orgId, t.studentId)
      .where(sql`"deleted_at" IS NULL`),
    idxOrg: index("ac_alumni_org_idx").on(t.orgId),
    idxStudent: index("ac_alumni_student_idx").on(t.studentId),
  }),
);

export type AcAlumnus = typeof acAlumni.$inferSelect;
export type NewAcAlumnus = typeof acAlumni.$inferInsert;
