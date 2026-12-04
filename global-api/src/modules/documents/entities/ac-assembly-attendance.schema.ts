import {
  check,
  foreignKey,
  index,
  pgEnum,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { orgMemberships } from "@modules/memberships/entities/org-membership.schema";
import { organizations } from "@modules/organizations/entities/organization.schema";
import { user } from "@common/auth/entities/user.schema";
import { acAssemblies } from "./ac-assembly.schema";

/**
 * Présent, absent, excusé. Being REPRESENTED is deliberately NOT a fourth value:
 * a procuration is orthogonal to why you are away, and "absent excusé, pouvoir
 * donné à X" is the single most common line on a real procès verbal. Collapsing
 * the two would force the secretary to choose between recording the excuse and
 * recording the pouvoir.
 */
export const acAttendanceStatusEnum = pgEnum("ac_attendance_status", [
  "PRESENT",
  "ABSENT",
  "EXCUSE",
]);

/**
 * One line of a meeting's feuille de présence.
 *
 * Keyed on `membershipId`, not `studentId`: the membership already carries the
 * org and the mandate, and the electorate a quorum is measured against is the
 * roster OF THAT MANDATE. Removing a member is a soft `archived_at` on
 * `org_memberships`, so the row survives and a past sheet stays readable; the
 * CASCADE fires only on a real hard delete (GDPR purge, permanentDelete), which
 * is the wanted behaviour.
 *
 * NO `deleted_at`, deliberately, following `ac_member_roles`: a présence is a
 * toggle, not an entity, and clearing a line is a real DELETE. `audit_logs`
 * still records the writes.
 *
 * `orgId` and `mandateYear` are denormalised off the membership and held honest
 * by composite foreign keys rather than by a service check. That matters more
 * here than convenience: an A&C bypasses GrantGuard, so `@AllowGroups` is its
 * only gate and GroupsGuard fails open, and this makes a cross-org or
 * wrong-mandate attendance line unrepresentable rather than merely unreachable.
 * The proxy FK is skipped by Postgres MATCH SIMPLE when the column is NULL,
 * which is exactly the semantics wanted for an optional procuration.
 */
export const acAssemblyAttendance = pgTable(
  "ac_assembly_attendance",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    assemblyId: uuid("assembly_id")
      .notNull()
      .references(() => acAssemblies.id, { onDelete: "cascade" }),
    membershipId: uuid("membership_id")
      .notNull()
      .references(() => orgMemberships.id, { onDelete: "cascade" }),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    mandateYear: text("mandate_year").notNull(),
    status: acAttendanceStatusEnum("status").notNull(),
    representedByMembershipId: uuid("represented_by_membership_id").references(
      () => orgMemberships.id,
      { onDelete: "set null" },
    ),
    recordedBy: text("recorded_by").references(() => user.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => ({
    uniqLine: unique("ac_assembly_attendance_uniq").on(t.assemblyId, t.membershipId),
    fkAssemblyOrg: foreignKey({
      columns: [t.assemblyId, t.orgId],
      foreignColumns: [acAssemblies.id, acAssemblies.orgId],
      name: "ac_assembly_attendance_assembly_org_fk",
    }),
    fkMembership: foreignKey({
      columns: [t.membershipId, t.orgId, t.mandateYear],
      foreignColumns: [orgMemberships.id, orgMemberships.orgId, orgMemberships.mandateYear],
      name: "ac_assembly_attendance_membership_org_mandate_fk",
    }),
    fkProxy: foreignKey({
      columns: [t.representedByMembershipId, t.orgId, t.mandateYear],
      foreignColumns: [orgMemberships.id, orgMemberships.orgId, orgMemberships.mandateYear],
      name: "ac_assembly_attendance_proxy_org_mandate_fk",
    }),
    // Somebody in the room represents nobody but themselves. A pouvoir is what
    // a member who is away gives, so it may only sit on an ABSENT or EXCUSE row.
    proxyStatusChk: check(
      "ac_assembly_attendance_proxy_status_chk",
      sql`"represented_by_membership_id" IS NULL OR "status" <> 'PRESENT'`,
    ),
    selfProxyChk: check(
      "ac_assembly_attendance_self_proxy_chk",
      sql`"represented_by_membership_id" IS DISTINCT FROM "membership_id"`,
    ),
    idxAssembly: index("ac_assembly_attendance_assembly_idx").on(t.assemblyId),
    idxMembership: index("ac_assembly_attendance_membership_idx").on(t.membershipId),
    // The ON DELETE SET NULL on the proxy column scans this table when a
    // membership is hard-deleted; without the index that is a seq scan per
    // GDPR erasure.
    idxProxy: index("ac_assembly_attendance_proxy_idx").on(t.representedByMembershipId),
  }),
);

export type AcAssemblyAttendance = typeof acAssemblyAttendance.$inferSelect;
export type NewAcAssemblyAttendance = typeof acAssemblyAttendance.$inferInsert;
