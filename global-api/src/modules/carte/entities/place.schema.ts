import {
  pgTable,
  pgEnum,
  text,
  uuid,
  boolean,
  doublePrecision,
  index,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { relations, sql } from "drizzle-orm";
import { baseColumns } from "@common/database/base-columns";
import { organizations } from "@modules/organizations/entities/organization.schema";

/**
 * Where a place came from:
 *  - BDI: a standalone point authored by BDI staff (a building, café, bar, the
 *    library, a BDE partner…). Its name/description/photo are authored directly.
 *  - AC: an Asso&Club's own location, dropped by that A&C on the dashboard map.
 *    Its `orgId` is set; name/logo/short description are resolved from the org's
 *    published fiche at read time, so the A&C only manages the pin (+ room code).
 */
export const placeSourceEnum = pgEnum("place_source", ["BDI", "AC"]);

/**
 * A single marker on the campus map. Real geographic coordinates (no PostGIS — a
 * single campus with a flat marker list doesn't need geospatial indexing). A&C
 * locations are immediate/unmoderated (`source = 'AC'`, one active row per org,
 * enforced both in the service and by the partial unique index below); BDI can
 * hide any marker (`isHidden`) without deleting it.
 *
 * `name`/`description`/`imageUrl` are authored only for `source = 'BDI'`; for
 * `source = 'AC'` they stay null and the read layer fills them from the org +
 * its latest APPROVED AC_PROFILE.
 */
export const places = pgTable(
  "places",
  {
    ...baseColumns,
    source: placeSourceEnum("source").notNull().default("BDI"),
    /** Set ⇔ this is an A&C's own location; cascade-deletes with the org. */
    orgId: uuid("org_id").references(() => organizations.id, { onDelete: "cascade" }),
    name: text("name"),
    slug: text("slug"),
    description: text("description"),
    imageUrl: text("image_url"),
    /** Building / room reference, e.g. "AB1-A300". */
    buildingCode: text("building_code"),
    lat: doublePrecision("lat").notNull(),
    lng: doublePrecision("lng").notNull(),
    /** BDI override: hide a marker from the public map without deleting it. */
    isHidden: boolean("is_hidden").notNull().default(false),
    createdBy: text("created_by"),
  },
  (t) => ({
    idxOrg: index("places_org_idx").on(t.orgId),
    idxVisible: index("places_visible_idx").on(t.isHidden, t.deletedAt),
    // Slugs are optional (only standalone BDI places need a stable one) and
    // unique among active rows.
    uniqSlug: uniqueIndex("places_slug_uniq")
      .on(t.slug)
      .where(sql`"slug" IS NOT NULL AND "deleted_at" IS NULL`),
    // At most one active A&C-owned place per org (the A&C "moves" this one pin).
    uniqAcPerOrg: uniqueIndex("places_one_ac_per_org_uniq")
      .on(t.orgId)
      .where(sql`"source" = 'AC' AND "deleted_at" IS NULL`),
  }),
);

export const placesRelations = relations(places, ({ one }) => ({
  org: one(organizations, {
    fields: [places.orgId],
    references: [organizations.id],
  }),
}));

export type Place = typeof places.$inferSelect;
export type NewPlace = typeof places.$inferInsert;
