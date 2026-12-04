import { pgTable, pgEnum, text, uuid, uniqueIndex, index } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { relations } from "drizzle-orm";
import { baseColumns } from "@common/database/base-columns";
import { organizations } from "./organization.schema";
import { bdePoles } from "@modules/bde/entities/bde-pole.schema";

/**
 * V1 reporting axis. A "spending entity" is the unit the Bilan groups by — a
 * mix of:
 *   - ORG_LINE: 1:1 mirror of a real organization (every UMBRELLA/CLUB/ASSO
 *     gets one auto-created; every non-bureau BDE pôle gets one parented to
 *     UMBRELLA). Used when transactions/budgets target the org as a whole.
 *   - EVENT: a one-off line owned by an org (Ovalies, TOSS, WEI under BDS).
 *   - AD_HOC: anything that doesn't fit (e.g., "Cotisation BDA").
 *
 * TWO SOURCES create these, and the row deliberately does not record which:
 *   - the BDE, when a subvention is allocated to a project (the commission's
 *     result), which also attaches a `budget_allocation`;
 *   - the organization itself, to classify its own spending, with no allocation.
 * What tells them apart is whether any `budget_allocation` points at the row,
 * not a flag on it. Both are visible to everyone: knowing that a line called
 * "Gala" exists is not the same as seeing what an association spent on it,
 * which stays behind `transactions.owner_org_id`.
 *
 * Every entity rolls up to a real organization via `parentOrgId` (NOT NULL).
 * This keeps the relationship visible in SQL joins and lets the Bilan group
 * by parent without an awkward "loose" branch.
 *
 * Transactions and budget allocations all FK to this table.
 */
export const spendingEntityKindEnum = pgEnum("spending_entity_kind", [
  "ORG_LINE",
  "EVENT",
  "AD_HOC",
]);

export const spendingEntities = pgTable(
  "spending_entities",
  {
    ...baseColumns,
    name: text("name").notNull(),
    kind: spendingEntityKindEnum("kind").notNull(),
    parentOrgId: uuid("parent_org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    /**
     * Optional FK to a BDE pôle. Only meaningful when `parentOrgId` is the
     * UMBRELLA org — it splits "BDE-global" entities (NULL) from
     * "pôle-owned" entities (set to the pôle id, e.g. "Concerts" under BDA).
     */
    bdePoleId: uuid("bde_pole_id").references(() => bdePoles.id, { onDelete: "restrict" }),
  },
  (table) => ({
    uniqParentName: uniqueIndex("spending_entities_parent_name_uniq")
      .on(table.parentOrgId, table.name)
      .where(sql`"deleted_at" IS NULL`),
    idxParent: index("spending_entities_parent_idx").on(table.parentOrgId),
    idxKind: index("spending_entities_kind_idx").on(table.kind),
    idxPole: index("spending_entities_pole_idx").on(table.bdePoleId),
  }),
);

export const spendingEntitiesRelations = relations(spendingEntities, ({ one }) => ({
  parentOrg: one(organizations, {
    fields: [spendingEntities.parentOrgId],
    references: [organizations.id],
  }),
  bdePole: one(bdePoles, {
    fields: [spendingEntities.bdePoleId],
    references: [bdePoles.id],
  }),
}));

export type SpendingEntity = typeof spendingEntities.$inferSelect;
export type NewSpendingEntity = typeof spendingEntities.$inferInsert;
