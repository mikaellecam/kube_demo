import { check, pgTable, smallint, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { baseColumns } from "@common/database/base-columns";
import { organizations } from "@modules/organizations/entities/organization.schema";
import { acAssemblyKindEnum } from "./ac-assembly.schema";

/**
 * An org's default quorum per kind of meeting, read from its own statuts.
 * At most one live row per (org, kind), so at most seven rows per org.
 *
 * A table rather than jsonb on `organizations`: that table belongs to the
 * organizations module, and routing an A&C editing its own quorum through
 * OrganizationsService is a worse seam than a small table in the module that
 * already owns meetings.
 *
 * These are DEFAULTS only. `AcAssembliesService.create` copies the pair onto the
 * meeting, and nothing reads back through here afterwards, so editing a rule
 * never changes the verdict on a meeting already held.
 */
export const acQuorumRules = pgTable(
  "ac_quorum_rules",
  {
    ...baseColumns,
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    kind: acAssemblyKindEnum("kind").notNull(),
    numerator: smallint("numerator").notNull(),
    denominator: smallint("denominator").notNull(),
  },
  (t) => ({
    // Partial, not plain. A soft-deleted rule must not keep reserving its
    // (org, kind) slot, or an org that removed a rule could never set one again.
    uniqOrgKind: uniqueIndex("ac_quorum_rules_org_kind_uniq")
      .on(t.orgId, t.kind)
      .where(sql`"deleted_at" IS NULL`),
    fractionChk: check(
      "ac_quorum_rules_fraction_chk",
      sql`"denominator" > 0 AND "numerator" > 0 AND "numerator" <= "denominator"`,
    ),
  }),
);

export type AcQuorumRule = typeof acQuorumRules.$inferSelect;
export type NewAcQuorumRule = typeof acQuorumRules.$inferInsert;
