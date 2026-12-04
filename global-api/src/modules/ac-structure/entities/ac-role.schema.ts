import {
  boolean,
  index,
  integer,
  pgEnum,
  pgTable,
  text,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { baseColumns } from "@common/database/base-columns";
import { organizations } from "@modules/organizations/entities/organization.schema";

/**
 * Scope of a role: a seat on the bureau, or a seat inside a pôle.
 *
 * Deliberately NOT the BDE's `bde_role_scope`: sharing one enum would couple a
 * future BDE-side `ALTER TYPE` to every A&C org chart.
 */
export const acRoleScopeEnum = pgEnum("ac_role_scope", ["BUREAU", "POLE"]);

/**
 * The two roles the rest of the platform must identify by meaning rather than by
 * name, because `ac_mandates` stores them as columns.
 */
export const acRoleOfficerKindEnum = pgEnum("ac_role_officer_kind", ["PRESIDENT", "TREASURER"]);

/**
 * A role in ONE organization's catalogue.
 *
 * Per-org, unlike the BDE's single global `bde_roles` table. That is what makes
 * "orgs may rename, reorder and add" safe: one association renaming Président to
 * Chef cannot touch another's chart, and a custom role costs nothing. Every CLUB
 * and ASSOCIATION is seeded with the same eleven defaults.
 *
 * `officerKind` is the link to `ac_mandates.president_membership_id` /
 * `treasurer_membership_id`. It is IMMUTABLE and never exposed as an editable
 * field: an org renames the role and the kind rides along. A role carrying one
 * also cannot be deleted, because a mandate structurally needs it.
 *
 * `inCa` is the CA rule, STAMPED rather than inferred and never editable: every
 * bureau rôle is on the conseil d'administration, and so is the pôle
 * Responsable. Do not derive it from `sortOrder` instead: sort order is a per-org
 * catalogue property, so a pôle staffed with a Vice Responsable and no
 * Responsable would put the Vice on the CA, and dragging a list into a new order
 * would silently move governance. Do not derive it from the NAME either, or an
 * org that renames "Responsable" loses its CA.
 */
export const acRoles = pgTable(
  "ac_roles",
  {
    ...baseColumns,
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    scope: acRoleScopeEnum("scope").notNull(),
    sortOrder: integer("sort_order").notNull().default(0),
    officerKind: acRoleOfficerKindEnum("officer_kind"),
    /** Sits on the conseil d'administration: the bureau plus pôle responsables. */
    inCa: boolean("in_ca").notNull().default(false),
  },
  (t) => ({
    // Scope is part of the key on purpose: "Trésorier" may exist once on the
    // bureau and once as a pôle role, which some associations do use.
    uniqOrgScopeName: uniqueIndex("ac_roles_org_scope_name_uniq")
      .on(t.orgId, t.scope, sql`lower(${t.name})`)
      .where(sql`"deleted_at" IS NULL`),
    // One Président role per org, or the officer sync picks a different row on
    // every write. BDE defect 5 closed rather than inherited.
    uniqOrgOfficer: uniqueIndex("ac_roles_org_officer_uniq")
      .on(t.orgId, t.officerKind)
      .where(sql`"officer_kind" IS NOT NULL AND "deleted_at" IS NULL`),
    // The next two are trivially satisfied (id is the PK) and exist only as
    // targets of the composite FKs from ac_member_roles. Those are what make a
    // cross-org assignment, or an assignment whose denormalised scope /
    // officerKind drifted from the catalogue, structurally impossible.
    uniqIdOrgScope: unique("ac_roles_id_org_scope_uniq").on(t.id, t.orgId, t.scope),
    uniqIdOfficer: unique("ac_roles_id_officer_uniq").on(t.id, t.officerKind),
    idxOrgScope: index("ac_roles_org_scope_idx").on(t.orgId, t.scope, t.sortOrder),
  }),
);

export type AcRole = typeof acRoles.$inferSelect;
export type NewAcRole = typeof acRoles.$inferInsert;
