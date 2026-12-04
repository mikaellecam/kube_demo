import { pgTable, pgEnum, text, jsonb, uniqueIndex, index } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { baseColumns } from "@common/database/base-columns";

/**
 * How a campus building is highlighted on the map, matching the official
 * Mont-Houy plan's legend: INSA (red), UTILITY ("lieux d'utilité", blue), OTHER
 * (neutral). BDI sets this per building — OSM has no per-building INSA flag, so
 * it's curated knowledge that lives here, not in the (regenerable) basemap.
 */
export const buildingCategoryEnum = pgEnum("building_category", ["INSA", "UTILITY", "OTHER"]);

/** A GeoJSON Polygon or MultiPolygon (stored verbatim; served back as-is).
 *  Seeded footprints are Polygons; merged buildings may become MultiPolygons. */
export type BuildingGeometry =
  | { type: "Polygon"; coordinates: number[][][] }
  | { type: "MultiPolygon"; coordinates: number[][][][] };

/**
 * Campus building footprints + their highlight category. Seeded once from OSM
 * (buildings within the UPHF / INSA Mont-Houy grounds); BDI then classifies them
 * (INSA / UTILITY / OTHER) and removes the irrelevant ones (sheds, garages…).
 * The map fetches these at runtime, so regenerating `basemap.pmtiles` never
 * affects them. Soft-deleted (removed) buildings drop out of the public feed.
 */
export const campusBuildings = pgTable(
  "campus_buildings",
  {
    ...baseColumns,
    name: text("name"),
    category: buildingCategoryEnum("category").notNull().default("OTHER"),
    geometry: jsonb("geometry").$type<BuildingGeometry>().notNull(),
    /** Stable OSM ref (e.g. "way/123"), for dedup on re-import. */
    osmId: text("osm_id"),
  },
  (t) => ({
    uniqOsm: uniqueIndex("campus_buildings_osm_uniq")
      .on(t.osmId)
      .where(sql`"osm_id" IS NOT NULL AND "deleted_at" IS NULL`),
    idxCategory: index("campus_buildings_category_idx").on(t.category),
    idxActive: index("campus_buildings_active_idx").on(t.deletedAt),
  }),
);

export type CampusBuilding = typeof campusBuildings.$inferSelect;
export type NewCampusBuilding = typeof campusBuildings.$inferInsert;
