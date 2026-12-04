import { pgTable, text, integer, pgEnum } from "drizzle-orm/pg-core";
import { baseColumns } from "@common/database/base-columns";

export const bdeRoleScopeEnum = pgEnum("bde_role_scope", ["BUREAU", "POLE"]);

export const bdeRoles = pgTable("bde_roles", {
  ...baseColumns,
  name: text("name").notNull(),
  scope: bdeRoleScopeEnum("scope").notNull(),
  sortOrder: integer("sort_order").notNull().default(0),
});

export type BdeRole = typeof bdeRoles.$inferSelect;
export type NewBdeRole = typeof bdeRoles.$inferInsert;
