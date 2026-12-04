import { check, decimal, index, integer, pgEnum, pgTable, text, uuid } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { baseColumns } from "@common/database/base-columns";
import { eventProjects } from "./event-project.schema";

export const eventBudgetDirectionEnum = pgEnum("event_budget_direction", ["INCOME", "EXPENSE"]);

/**
 * One line of an event project's PLANNED budget (GENERAL-172): "Location salle,
 * dépense, 1 200,00". The actual figures are never stored here: they are read
 * from the treasury (the Bilan of the project's app events' spending entities),
 * only for treasury READ holders. Nothing here writes to the ledger.
 *
 * Amounts follow the API's rule: positive DECIMAL(10,2), direction separate.
 */
export const eventProjectBudgetLines = pgTable(
  "event_project_budget_lines",
  {
    ...baseColumns,
    projectId: uuid("project_id")
      .notNull()
      .references(() => eventProjects.id, { onDelete: "cascade" }),
    label: text("label").notNull(),
    /** Free text with suggestions: Salle, Sécurité, Boissons, Billetterie... */
    category: text("category"),
    direction: eventBudgetDirectionEnum("direction").notNull(),
    amount: decimal("amount", { precision: 10, scale: 2 }).notNull(),
    notes: text("notes"),
    sortOrder: integer("sort_order").notNull().default(0),
    createdBy: text("created_by").notNull(),
  },
  (t) => ({
    amountPositive: check("event_project_budget_lines_amount_check", sql`"amount" >= 0`),
    idxProject: index("event_project_budget_lines_project_idx").on(t.projectId, t.deletedAt),
  }),
);

export type EventProjectBudgetLine = typeof eventProjectBudgetLines.$inferSelect;
export type EventBudgetDirection = (typeof eventBudgetDirectionEnum.enumValues)[number];
