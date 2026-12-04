import { pgTable, uuid, uniqueIndex, index } from "drizzle-orm/pg-core";
import { relations } from "drizzle-orm";
import { baseColumns } from "@common/database/base-columns";
import { organizations } from "./organization.schema";
import { acCategories } from "./ac-category.schema";

/**
 * Join: which A&C themes an organization belongs to. A live row (`deletedAt`
 * NULL) means assigned; removing a theme soft-deletes the row and re-adding it
 * restores the same row (unique orgId+categoryId, upserted — mirrors
 * `org_subscriptions`). Capped at 3 active rows per org in the service layer.
 *
 * `org_id` cascade-deletes with the org; `category_id` is RESTRICT — categories
 * are only ever soft-deleted (archived) via the API, never hard-deleted, so the
 * FK never actually blocks an archive.
 */
export const orgCategories = pgTable(
  "org_categories",
  {
    ...baseColumns,
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    categoryId: uuid("category_id")
      .notNull()
      .references(() => acCategories.id, { onDelete: "restrict" }),
  },
  (t) => ({
    // Plain (non-partial) unique so the soft-delete + onConflictDoUpdate revive
    // pattern works, exactly like org_subscriptions.
    uniqOrgCategory: uniqueIndex("org_categories_org_category_uniq").on(t.orgId, t.categoryId),
    idxOrg: index("org_categories_org_idx").on(t.orgId),
    idxCategory: index("org_categories_category_idx").on(t.categoryId),
  }),
);

export const orgCategoriesRelations = relations(orgCategories, ({ one }) => ({
  org: one(organizations, {
    fields: [orgCategories.orgId],
    references: [organizations.id],
  }),
  category: one(acCategories, {
    fields: [orgCategories.categoryId],
    references: [acCategories.id],
  }),
}));

export type OrgCategory = typeof orgCategories.$inferSelect;
export type NewOrgCategory = typeof orgCategories.$inferInsert;
