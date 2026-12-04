import { pgTable, text, uuid, timestamp, pgEnum, uniqueIndex } from "drizzle-orm/pg-core";
import { user } from "@common/auth/entities/user.schema";

export const grantLevelEnum = pgEnum("grant_level", ["read", "write"]);

/**
 * Per-module access grants on top of Authentik group membership.
 *
 * dashboard-spec.md §4.2: Each grant is (user, module, level). `write` implies
 * `read`. BDI bypasses these checks (no row needed). The annual reset clears
 * the entire table.
 *
 * Modules are stored as free-form text so adding a new module doesn't require
 * a migration — the V0 list is in src/types/auth.ts (frontend) and the
 * MODULES const here.
 */
export const permissionGrants = pgTable(
  "permission_grants",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    module: text("module").notNull(),
    level: grantLevelEnum("level").notNull(),
    grantedBy: text("granted_by").references(() => user.id, { onDelete: "set null" }),
    grantedAt: timestamp("granted_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    uniqueUserModule: uniqueIndex("permission_grants_user_module_uniq").on(
      table.userId,
      table.module,
    ),
  }),
);

export type PermissionGrantRow = typeof permissionGrants.$inferSelect;
export type NewPermissionGrant = typeof permissionGrants.$inferInsert;
