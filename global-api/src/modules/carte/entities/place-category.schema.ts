import { pgTable, text, integer, boolean, uniqueIndex, index } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { baseColumns } from "@common/database/base-columns";

/**
 * BDI-managed reference list of place categories — the campus-map filter chips
 * (Sports, Bars, Loisirs, Culture, "Lieux cultes de l'INSA", …). This is a
 * SEPARATE taxonomy from `ac_categories`: places include non-A&C things (bars,
 * buildings, the library, BDE partners), so the map needs its own category set.
 *
 * `slug` is the stable, immutable filter key the mobile app keys on — renaming a
 * category changes its display `name` but never its `slug`. `sortOrder` drives a
 * stable display order in the pickers and the map chip row. Soft-deleted
 * (archived) categories drop out of the master list and the place join, but
 * existing `place_category_links` survive so a restore brings them back.
 */
export const placeCategories = pgTable(
  "place_categories",
  {
    ...baseColumns,
    name: text("name").notNull(),
    slug: text("slug").notNull(),
    sortOrder: integer("sort_order").notNull().default(0),
    /**
     * Map badge: a FontAwesome6 Solid glyph name and the disc colour behind it.
     * Shape-checked only (dto): the preset icon list lives in the clients, which
     * draw an unknown icon as the default pin.
     */
    icon: text("icon").notNull().default("location-dot"),
    color: text("color").notNull().default("#5F6368"),
    /** Shown at every zoom on the app map; false = only from close zoom or
     *  when its chip is active (e.g. Sports). */
    featured: boolean("featured").notNull().default(true),
  },
  (t) => ({
    // Name is unique among active rows only (an archived category frees its name).
    uniqName: uniqueIndex("place_categories_name_uniq")
      .on(t.name)
      .where(sql`"deleted_at" IS NULL`),
    // Slug is the immutable filter key — globally unique, even across archives.
    uniqSlug: uniqueIndex("place_categories_slug_uniq").on(t.slug),
    idxSort: index("place_categories_sort_idx").on(t.sortOrder),
  }),
);

export type PlaceCategory = typeof placeCategories.$inferSelect;
export type NewPlaceCategory = typeof placeCategories.$inferInsert;
