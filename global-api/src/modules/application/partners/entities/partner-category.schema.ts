import { pgTable, text, integer, uniqueIndex, index } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { baseColumns } from "@common/database/base-columns";

/**
 * BDE-managed reference list of partner categories — the filter chips on the
 * mobile "Partenaires" screen (Vêtements, Restauration, Sport, Culture…). A
 * THIRD taxonomy alongside `ac_categories` and `place_categories`: a brand is
 * neither an asso nor a point on the campus map, so it needs its own set.
 *
 * `slug` is the stable, immutable filter key the mobile app keys on — renaming a
 * category changes its display `name` but never its `slug`. `sortOrder` drives a
 * stable display order in the picker and the chip row. Soft-deleted (archived)
 * categories drop out of the master list and the partner join, but existing
 * `partner_category_links` survive so a restore brings them back.
 */
export const partnerCategories = pgTable(
  "partner_categories",
  {
    ...baseColumns,
    name: text("name").notNull(),
    slug: text("slug").notNull(),
    sortOrder: integer("sort_order").notNull().default(0),
  },
  (t) => ({
    // Name is unique among active rows only (an archived category frees its name).
    uniqName: uniqueIndex("partner_categories_name_uniq")
      .on(t.name)
      .where(sql`"deleted_at" IS NULL`),
    // Slug is the immutable filter key — globally unique, even across archives.
    uniqSlug: uniqueIndex("partner_categories_slug_uniq").on(t.slug),
    idxSort: index("partner_categories_sort_idx").on(t.sortOrder),
  }),
);

export type PartnerCategory = typeof partnerCategories.$inferSelect;
export type NewPartnerCategory = typeof partnerCategories.$inferInsert;
