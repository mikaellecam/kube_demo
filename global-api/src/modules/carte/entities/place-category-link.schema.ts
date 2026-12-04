import { pgTable, uuid, uniqueIndex, index } from "drizzle-orm/pg-core";
import { relations } from "drizzle-orm";
import { baseColumns } from "@common/database/base-columns";
import { places } from "./place.schema";
import { placeCategories } from "./place-category.schema";

/**
 * Join: which categories a place belongs to. A live row (`deletedAt` NULL) means
 * assigned; removing a category soft-deletes the row and re-adding it restores
 * the same row (unique placeId+categoryId, upserted — mirrors `org_categories`).
 *
 * `place_id` cascade-deletes with the place; `category_id` is RESTRICT —
 * categories are only ever soft-deleted (archived) via the API, never
 * hard-deleted, so the FK never actually blocks an archive.
 */
export const placeCategoryLinks = pgTable(
  "place_category_links",
  {
    ...baseColumns,
    placeId: uuid("place_id")
      .notNull()
      .references(() => places.id, { onDelete: "cascade" }),
    categoryId: uuid("category_id")
      .notNull()
      .references(() => placeCategories.id, { onDelete: "restrict" }),
  },
  (t) => ({
    // Plain (non-partial) unique so the soft-delete + onConflictDoUpdate revive
    // pattern works, exactly like org_categories.
    uniqPlaceCategory: uniqueIndex("place_category_links_place_category_uniq").on(
      t.placeId,
      t.categoryId,
    ),
    idxPlace: index("place_category_links_place_idx").on(t.placeId),
    idxCategory: index("place_category_links_category_idx").on(t.categoryId),
  }),
);

export const placeCategoryLinksRelations = relations(placeCategoryLinks, ({ one }) => ({
  place: one(places, {
    fields: [placeCategoryLinks.placeId],
    references: [places.id],
  }),
  category: one(placeCategories, {
    fields: [placeCategoryLinks.categoryId],
    references: [placeCategories.id],
  }),
}));

export type PlaceCategoryLink = typeof placeCategoryLinks.$inferSelect;
export type NewPlaceCategoryLink = typeof placeCategoryLinks.$inferInsert;
