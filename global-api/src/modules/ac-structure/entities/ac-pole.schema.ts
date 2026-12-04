import { integer, pgTable, text, unique, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { baseColumns } from "@common/database/base-columns";
import { organizations } from "@modules/organizations/entities/organization.schema";

/**
 * A team inside one A&C organization.
 *
 * There is deliberately NO `is_bureau` flag, and that is the one structural
 * break from `bde_poles`. The bureau is not a pôle: it is the set of
 * BUREAU-scope assignments, which carry `pole_id IS NULL`. That is precisely
 * what makes "a member of the roster with no pôle at all" expressible, and it is
 * why `bde_pole_members.pole_id NOT NULL` could never model an association.
 * Nobody adds the flag back for symmetry.
 *
 * Pôles are org-scoped, NOT mandate-scoped. Consequence, accepted: renaming a
 * pôle rewrites every historical org chart, and archiving one keeps it visible
 * in past charts (queries resolve pôles by id including soft-deleted ones).
 * Snapshotting the name onto each assignment is not worth it for V1.
 */
export const acPoles = pgTable(
  "ac_poles",
  {
    ...baseColumns,
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    slug: text("slug").notNull(),
    sortOrder: integer("sort_order").notNull().default(0),
  },
  (t) => ({
    uniqOrgName: uniqueIndex("ac_poles_org_name_uniq")
      .on(t.orgId, sql`lower(${t.name})`)
      .where(sql`"deleted_at" IS NULL`),
    uniqOrgSlug: uniqueIndex("ac_poles_org_slug_uniq")
      .on(t.orgId, t.slug)
      .where(sql`"deleted_at" IS NULL`),
    // Trivially satisfied; the target of ac_member_roles' composite FK.
    uniqIdOrg: unique("ac_poles_id_org_uniq").on(t.id, t.orgId),
  }),
);

export type AcPole = typeof acPoles.$inferSelect;
export type NewAcPole = typeof acPoles.$inferInsert;
