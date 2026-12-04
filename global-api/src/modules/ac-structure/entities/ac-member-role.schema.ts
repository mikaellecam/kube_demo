import {
  check,
  foreignKey,
  index,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { organizations } from "@modules/organizations/entities/organization.schema";
import { orgMemberships } from "@modules/memberships/entities/org-membership.schema";
import { user } from "@common/auth/entities/user.schema";
import { acPoles } from "./ac-pole.schema";
import { acRoles, acRoleOfficerKindEnum, acRoleScopeEnum } from "./ac-role.schema";

/**
 * One role held by one roster row: "Camille is Secrétaire", "Camille is also
 * Responsable of the pôle Événements".
 *
 * Keyed on `membershipId`, not on (student, org, mandate). That is what makes it
 * inherit mandate scoping and the CASCADE for free, and it is why the students
 * merge path needs no special handling for this table.
 *
 * NO `deleted_at`, deliberately. An assignment is a toggle, not an entity:
 * unassigning is a real DELETE. That avoids accumulating one tombstone per
 * toggle (the tension `org_categories` documents when it explains why it uses a
 * PLAIN unique plus a revive), and it keeps every chart join free of
 * `deleted_at IS NULL` predicates on this side. `audit_logs` still records the
 * writes.
 *
 * Four columns are denormalised off the membership and the role, and each is
 * held honest by a composite foreign key rather than by a service check:
 *
 * - `orgId` + `mandateYear` -> org_memberships(id, org_id, mandate_year).
 *   Always checked. Also gives the chart its access path with no join.
 * - `scope` -> ac_roles(id, org_id, scope). Always checked, so a cross-org role
 *   uuid and a scope that drifted from the catalogue are both impossible.
 * - `officerKind` -> ac_roles(id, officer_kind). Postgres MATCH SIMPLE skips a
 *   composite FK when any referencing column is NULL, which is exactly the
 *   semantics wanted here: a row claiming no officer kind asserts nothing, and a
 *   row that DOES claim one must be held by a role that really carries it.
 *   The residual hole is a row that leaves `officerKind` NULL on the président
 *   role and so escapes the uniqueness below. It is reachable only from a bug in
 *   the single service insert path, which copies the value off the role.
 */
export const acMemberRoles = pgTable(
  "ac_member_roles",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    membershipId: uuid("membership_id")
      .notNull()
      .references(() => orgMemberships.id, { onDelete: "cascade" }),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    mandateYear: text("mandate_year").notNull(),
    // NO ACTION, not RESTRICT. Both refuse to orphan an assignment, which is the
    // point: `role_id` is never nullified, so BDE defect 2 (delete a role, every
    // holder becomes invisible through an inner join while still occupying its
    // slot) cannot happen. But RESTRICT is checked per row and is not
    // deferrable, and OrganizationsService.permanentDelete cascades along two
    // independent paths (organizations -> ac_roles, and organizations ->
    // org_memberships -> ac_member_roles) whose relative order is unspecified.
    // RESTRICT would therefore abort an org delete intermittently with a raw
    // 23503. NO ACTION defers its check to end of statement and lets the cascade
    // complete.
    roleId: uuid("role_id")
      .notNull()
      .references(() => acRoles.id, { onDelete: "no action" }),
    scope: acRoleScopeEnum("scope").notNull(),
    poleId: uuid("pole_id").references(() => acPoles.id, { onDelete: "no action" }),
    officerKind: acRoleOfficerKindEnum("officer_kind"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    createdBy: text("created_by").references(() => user.id, { onDelete: "set null" }),
  },
  (t) => ({
    // NULLS NOT DISTINCT is load-bearing. With the default NULLS DISTINCT, the
    // same bureau role inserts twice for the same person (both rows carrying
    // pole_id NULL) with no violation, and the chart renders two Président
    // chips. Postgres 16 supports it, and drizzle 0.36 exposes
    // nullsNotDistinct() on unique() but NOT on uniqueIndex(), which is why this
    // is a table constraint. It is also what lets the assign path use
    // onConflictDoNothing with an explicit target.
    uniqAssignment: unique("ac_member_roles_uniq")
      .on(t.membershipId, t.roleId, t.poleId)
      .nullsNotDistinct(),
    // One président and one trésorier per mandate, at the database level.
    uniqOfficerPerMandate: uniqueIndex("ac_member_roles_officer_uniq")
      .on(t.orgId, t.mandateYear, t.officerKind)
      .where(sql`"officer_kind" IS NOT NULL`),
    fkMembership: foreignKey({
      columns: [t.membershipId, t.orgId, t.mandateYear],
      foreignColumns: [orgMemberships.id, orgMemberships.orgId, orgMemberships.mandateYear],
      name: "ac_member_roles_membership_org_mandate_fk",
    }),
    fkRoleScope: foreignKey({
      columns: [t.roleId, t.orgId, t.scope],
      foreignColumns: [acRoles.id, acRoles.orgId, acRoles.scope],
      name: "ac_member_roles_role_org_scope_fk",
    }),
    fkRoleOfficer: foreignKey({
      columns: [t.roleId, t.officerKind],
      foreignColumns: [acRoles.id, acRoles.officerKind],
      name: "ac_member_roles_role_officer_fk",
    }),
    fkPoleOrg: foreignKey({
      columns: [t.poleId, t.orgId],
      foreignColumns: [acPoles.id, acPoles.orgId],
      name: "ac_member_roles_pole_org_fk",
    }),
    // The invariant the whole model rests on: a bureau seat has no pôle, and a
    // pôle seat has one. Precedent: ac_documents_scope_mandate_chk in 0079.
    scopePoleChk: check(
      "ac_member_roles_scope_pole_chk",
      sql`("scope" = 'BUREAU' AND "pole_id" IS NULL) OR ("scope" = 'POLE' AND "pole_id" IS NOT NULL)`,
    ),
    idxOrgMandate: index("ac_member_roles_org_mandate_idx").on(t.orgId, t.mandateYear),
    idxRole: index("ac_member_roles_role_idx").on(t.roleId),
    idxPole: index("ac_member_roles_pole_idx").on(t.poleId),
  }),
);

export type AcMemberRole = typeof acMemberRoles.$inferSelect;
export type NewAcMemberRole = typeof acMemberRoles.$inferInsert;
