import { pgTable, uuid, uniqueIndex, index } from "drizzle-orm/pg-core";
import { relations } from "drizzle-orm";
import { baseColumns } from "@common/database/base-columns";
import { partners } from "./partner.schema";
import { partnerCategories } from "./partner-category.schema";

/**
 * Join: which categories a partner belongs to. A live row (`deletedAt` NULL)
 * means assigned; removing a category soft-deletes the row and re-adding it
 * restores the same row (unique partnerId+categoryId, upserted — mirrors
 * `place_category_links` and `org_categories`).
 *
 * `partner_id` cascade-deletes with the partner; `category_id` is RESTRICT —
 * categories are only ever soft-deleted (archived) via the API, never
 * hard-deleted, so the FK never actually blocks an archive.
 */
export const partnerCategoryLinks = pgTable(
  "partner_category_links",
  {
    ...baseColumns,
    partnerId: uuid("partner_id")
      .notNull()
      .references(() => partners.id, { onDelete: "cascade" }),
    categoryId: uuid("category_id")
      .notNull()
      .references(() => partnerCategories.id, { onDelete: "restrict" }),
  },
  (t) => ({
    // Plain (non-partial) unique so the soft-delete + onConflictDoUpdate revive
    // pattern works, exactly like place_category_links.
    uniqPartnerCategory: uniqueIndex("partner_category_links_partner_category_uniq").on(
      t.partnerId,
      t.categoryId,
    ),
    idxPartner: index("partner_category_links_partner_idx").on(t.partnerId),
    idxCategory: index("partner_category_links_category_idx").on(t.categoryId),
  }),
);

export const partnerCategoryLinksRelations = relations(partnerCategoryLinks, ({ one }) => ({
  partner: one(partners, {
    fields: [partnerCategoryLinks.partnerId],
    references: [partners.id],
  }),
  category: one(partnerCategories, {
    fields: [partnerCategoryLinks.categoryId],
    references: [partnerCategories.id],
  }),
}));

export type PartnerCategoryLink = typeof partnerCategoryLinks.$inferSelect;
export type NewPartnerCategoryLink = typeof partnerCategoryLinks.$inferInsert;
