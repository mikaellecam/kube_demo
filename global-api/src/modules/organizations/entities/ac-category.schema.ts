import { pgTable, text, integer, uniqueIndex, index } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { baseColumns } from "@common/database/base-columns";

/**
 * BDI-managed reference list of A&C themes (Sport, Sciences & Technologie, …).
 * Each association/club picks up to a few of these on its "Mon org" page; the
 * mobile "Assos & Clubs" directory filters by them (replacing the old Club/Asso
 * filter). The BDI can grow this list over time.
 *
 * `slug` is the stable, immutable filter key the mobile app keys on — renaming a
 * category changes its display `name` but never its `slug`. `sortOrder` drives a
 * stable display order in the pickers and the directory dropdown. Soft-deleted
 * (archived) categories drop out of the master list and the directory join, but
 * existing `org_categories` links survive so a restore brings them back.
 */
export const acCategories = pgTable(
  "ac_categories",
  {
    ...baseColumns,
    name: text("name").notNull(),
    slug: text("slug").notNull(),
    sortOrder: integer("sort_order").notNull().default(0),
  },
  (t) => ({
    // Name is unique among active rows only (an archived theme frees its name).
    uniqName: uniqueIndex("ac_categories_name_uniq")
      .on(t.name)
      .where(sql`"deleted_at" IS NULL`),
    // Slug is the immutable filter key — globally unique, even across archives.
    uniqSlug: uniqueIndex("ac_categories_slug_uniq").on(t.slug),
    idxSort: index("ac_categories_sort_idx").on(t.sortOrder),
  }),
);

export type AcCategory = typeof acCategories.$inferSelect;
export type NewAcCategory = typeof acCategories.$inferInsert;
