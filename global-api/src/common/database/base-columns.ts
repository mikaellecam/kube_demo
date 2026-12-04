import { uuid, timestamp } from "drizzle-orm/pg-core";

/**
 * Shared column definitions for all entities.
 * Every table MUST include these columns.
 *
 * Usage in schema files:
 *   import { baseColumns } from "@common/database/base-columns";
 *   export const myTable = pgTable("my_table", {
 *     ...baseColumns,
 *     // ... table-specific columns
 *   });
 */
export const baseColumns = {
  id: uuid("id").defaultRandom().primaryKey(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  deletedAt: timestamp("deleted_at", { withTimezone: true }),
};
