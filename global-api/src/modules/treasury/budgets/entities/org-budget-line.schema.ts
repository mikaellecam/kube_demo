import { pgTable, text, uuid, decimal, index } from "drizzle-orm/pg-core";
import { baseColumns } from "@common/database/base-columns";
import { organizations } from "@modules/organizations/entities/organization.schema";
import { spendingEntities } from "@modules/organizations/entities/spending-entity.schema";
import { transactionDirectionEnum } from "@modules/treasury/transactions/entities/transaction.schema";

/**
 * One line of an organization's budget prévisionnel: what it PLANS to take in
 * or spend, before anything happens.
 *
 * Not `budget_allocations`, which is the BDE saying "here is your subvention":
 * one amount per spending entity per mandate, unique on that pair, no
 * direction, and not writable by the org. A prévisionnel is the mirror image —
 * many lines, both directions, authored by the organization, and for an
 * association it concerns money the BDE never sees. Making one table serve both
 * would break the unique constraint the mandate report depends on.
 *
 * Both org types get one. What differs is the window the réalisé is summed
 * over, not the plan: a club's actuals come from the BDE's ledger over the
 * mandate window (Feb→Feb), an association's from its own books over its
 * exercice (1 Sept → 31 Aug).
 */
export const orgBudgetLines = pgTable(
  "org_budget_lines",
  {
    ...baseColumns,
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    /** "YYYY-YYYY", the same label for a mandate and an exercice. */
    mandateYear: text("mandate_year").notNull(),
    /**
     * NULL = a line for the year as a whole ("Cotisations des membres"); set =
     * a line for one event or activity ("Gala"). `SET NULL` on delete so
     * archiving the entity degrades the plan to a year-level row rather than
     * erasing it.
     */
    spendingEntityId: uuid("spending_entity_id").references(() => spendingEntities.id, {
      onDelete: "set null",
    }),
    /**
     * Shares the enum with `transactions`, deliberately: a forecast and the
     * rows it is compared against must not be able to disagree about what
     * INCOME means.
     */
    direction: transactionDirectionEnum("direction").notNull(),
    label: text("label").notNull(),
    /** Positive, as everywhere in this module; `direction` carries the sign. */
    plannedAmount: decimal("planned_amount", { precision: 10, scale: 2 }).notNull(),
    comments: text("comments"),
  },
  (table) => ({
    idxOrgYear: index("org_budget_lines_org_year_idx").on(table.orgId, table.mandateYear),
    idxEntity: index("org_budget_lines_entity_idx").on(table.spendingEntityId),
    // No unique on (org, year, entity, direction) on purpose: an org may plan
    // several lines against one event ("Gala: salle", "Gala: traiteur"), which
    // is what makes it a line-by-line forecast rather than a single number.
  }),
);

export type OrgBudgetLine = typeof orgBudgetLines.$inferSelect;
export type NewOrgBudgetLine = typeof orgBudgetLines.$inferInsert;
