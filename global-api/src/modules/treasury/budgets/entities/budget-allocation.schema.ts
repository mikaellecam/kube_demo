import { pgTable, text, uuid, decimal, index, uniqueIndex } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { baseColumns } from "@common/database/base-columns";
import { spendingEntities } from "@modules/organizations/entities/spending-entity.schema";

/**
 * Budget allocation = "Subvention accordée sur mandat" for a spending entity
 * over a mandate year. V1 reporting links these to spending_entities (not raw
 * organizations) so the mandate report can compare actual vs. allocated by
 * the same axis the Bilan uses.
 *
 * Unique constraint on (spending_entity_id, mandate_year) prevents
 * double-allocating the same entity in the same mandate.
 */
export const budgetAllocations = pgTable(
  "budget_allocations",
  {
    ...baseColumns,
    /**
     * Optional display name. Defaults to the spending entity name when the
     * allocation is named after the entity (e.g. "Ovalies"). Free text lets
     * the treasurer override for compound budgets (e.g. "Ovalies — matériel").
     */
    name: text("name").notNull(),
    spendingEntityId: uuid("spending_entity_id").references(() => spendingEntities.id, {
      onDelete: "set null",
    }),
    allocatedAmount: decimal("allocated_amount", { precision: 10, scale: 2 }).notNull(),
    mandateYear: text("mandate_year").notNull(),
    comments: text("comments"),
  },
  (table) => ({
    idxMandate: index("budget_allocations_mandate_idx").on(table.mandateYear),
    idxEntity: index("budget_allocations_entity_idx").on(table.spendingEntityId),
    uniqEntityMandate: uniqueIndex("budget_allocations_entity_mandate_uniq")
      .on(table.spendingEntityId, table.mandateYear)
      .where(sql`"deleted_at" IS NULL AND "spending_entity_id" IS NOT NULL`),
  }),
);

export type BudgetAllocation = typeof budgetAllocations.$inferSelect;
export type NewBudgetAllocation = typeof budgetAllocations.$inferInsert;
