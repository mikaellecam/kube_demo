import {
  boolean,
  check,
  integer,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { baseColumns } from "@common/database/base-columns";
import { bdePoles } from "@modules/bde/entities/bde-pole.schema";
import { events } from "@modules/events/entities/event.schema";
import { organizations } from "@modules/organizations/entities/organization.schema";

/**
 * Whose inventory a row belongs to (GENERAL-186): null is the BDE's, an org id
 * is that A&C's own, isolated from the BDE's and from every other A&C's. Every
 * query names the scope, `orgId IS NULL` included: a BDE query that forgets it
 * lists every club's stock.
 */
const orgScope = () => uuid("org_id").references(() => organizations.id, { onDelete: "restrict" });

/**
 * Where the BDE keeps its stock: the container today, a room tomorrow. Flat on
 * purpose (no shelves or boxes as rows); an item's `spot` says where inside.
 */
export const storageLocations = pgTable("storage_locations", {
  ...baseColumns,
  orgId: orgScope(),
  name: text("name").notNull(),
  notes: text("notes"),
});

/**
 * The inventory's own category list, edited by inventory WRITE holders from the
 * dashboard: a hard choice on every item instead of free text, so "Alcool",
 * "alcools" and "Alcools " never become three filters. Ordered by name.
 * Deleting is soft; items keep the id and read as "Sans catégorie" through the
 * join, which filters on `deleted_at`.
 */
export const inventoryCategories = pgTable(
  "inventory_categories",
  {
    ...baseColumns,
    orgId: orgScope(),
    name: text("name").notNull(),
  },
  (t) => ({
    // Unique per inventory among live rows, compared case-insensitively. The
    // nil uuid stands for the BDE, whose org_id is null.
    uniqName: uniqueIndex("inventory_categories_name_uniq")
      .on(
        sql`coalesce(${t.orgId}, '00000000-0000-0000-0000-000000000000'::uuid)`,
        sql`lower(${t.name})`,
      )
      .where(sql`"deleted_at" IS NULL`),
  }),
);

/**
 * One row per item TYPE: three identical speakers are one row, quantity 3.
 * Names are precise (brand, model), the notes carry anything specific to one
 * unit. The quantity lives on the item's formats (`inventory_item_variants`),
 * one per size or volume (GENERAL-185).
 *
 * `ownerPoleId` is the item's SOURCE, not a permission: anyone holding the
 * `inventory` WRITE grant edits any item. Null means BDE commun.
 */
export const inventoryItems = pgTable("inventory_items", {
  ...baseColumns,
  orgId: orgScope(),
  name: text("name").notNull(),
  categoryId: uuid("category_id").references(() => inventoryCategories.id, {
    onDelete: "set null",
  }),
  /**
   * Relative `/api/inventory/photos/<uuid>.<ext>` for the BDE,
   * `/api/my-org/inventory/photos/...` for an A&C: the route of its scope, which
   * serves it behind that scope's read check.
   */
  photoUrl: text("photo_url"),
  /** Free text inside the location: "étagère du fond", "caisse bleue". */
  spot: text("spot"),
  notes: text("notes"),
  ownerPoleId: uuid("owner_pole_id").references(() => bdePoles.id, { onDelete: "set null" }),
  storageLocationId: uuid("storage_location_id")
    .notNull()
    .references(() => storageLocations.id, { onDelete: "restrict" }),
  /**
   * A BDE item the A&Cs may see, read-only, because the BDE lends it
   * (GENERAL-187). Meaningful on BDE items only: an A&C item never carries it.
   */
  visibleToAc: boolean("visible_to_ac").notNull().default(false),
  createdBy: text("created_by"),
});

/**
 * The stock rows of an item ("formats" in the UI), each counted and moved on its
 * own: Pepsi holds a "1,5 L" row and a "1,75 L" row (GENERAL-185). Every live
 * item has at least one. A single format may be unlabelled, and then the item
 * reads exactly as an item without formats; once there are two, each has a label.
 *
 * `quantity` only ever changes through InventoryService.adjustQuantity or a
 * reservation close, both of which audit old and new on the ITEM, so its history
 * stays one timeline.
 */
export const inventoryItemVariants = pgTable(
  "inventory_item_variants",
  {
    ...baseColumns,
    itemId: uuid("item_id")
      .notNull()
      .references(() => inventoryItems.id, { onDelete: "restrict" }),
    /** "1,5 L", "Taille M". Null only on an item's single format. */
    label: text("label"),
    quantity: integer("quantity").notNull().default(0),
  },
  (t) => ({
    quantityNonNegative: check("inventory_item_variants_quantity_check", sql`"quantity" >= 0`),
    // Unique per item among live rows, case-insensitively; at most one unlabelled.
    uniqLabel: uniqueIndex("inventory_item_variants_label_uniq")
      .on(t.itemId, sql`lower(coalesce(${t.label}, ''))`)
      .where(sql`"deleted_at" IS NULL`),
  }),
);

export const inventoryReservationStatusEnum = pgEnum("inventory_reservation_status", [
  "ACTIVE",
  "CLOSED",
  "CANCELLED",
]);

/**
 * A lock on quantities of several items over one date range, optionally for an
 * event (GENERAL-148). While ACTIVE its lines count against availability for
 * any overlapping range, and past `ends_at` it keeps locking until somebody
 * closes it: the real count is unknown until then.
 *
 * Closing records, per line, how many were used; that amount leaves the stock
 * in the same transaction. Cancelling releases the lock and touches nothing.
 * `pole_id` is the reserving team, data rather than permission, like an item's
 * owner pôle.
 */
export const inventoryReservations = pgTable(
  "inventory_reservations",
  {
    ...baseColumns,
    poleId: uuid("pole_id").references(() => bdePoles.id, { onDelete: "set null" }),
    eventId: uuid("event_id").references(() => events.id, { onDelete: "set null" }),
    startsAt: timestamp("starts_at", { withTimezone: true }).notNull(),
    endsAt: timestamp("ends_at", { withTimezone: true }).notNull(),
    note: text("note"),
    status: inventoryReservationStatusEnum("status").notNull().default("ACTIVE"),
    createdBy: text("created_by").notNull(),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    closedBy: text("closed_by"),
  },
  () => ({
    range: check("inventory_reservations_range_check", sql`"ends_at" > "starts_at"`),
  }),
);

export const inventoryReservationLines = pgTable(
  "inventory_reservation_lines",
  {
    ...baseColumns,
    reservationId: uuid("reservation_id")
      .notNull()
      .references(() => inventoryReservations.id, { onDelete: "cascade" }),
    variantId: uuid("variant_id")
      .notNull()
      .references(() => inventoryItemVariants.id, { onDelete: "restrict" }),
    quantity: integer("quantity").notNull(),
    /** Set when the reservation is closed: how many were used up. */
    consumedQuantity: integer("consumed_quantity"),
  },
  (t) => ({
    oneLinePerFormat: uniqueIndex("inventory_reservation_lines_variant_uniq").on(
      t.reservationId,
      t.variantId,
    ),
    quantityPositive: check("inventory_reservation_lines_quantity_check", sql`"quantity" > 0`),
    consumedWithinReserved: check(
      "inventory_reservation_lines_consumed_check",
      sql`"consumed_quantity" IS NULL OR ("consumed_quantity" >= 0 AND "consumed_quantity" <= "quantity")`,
    ),
  }),
);

export type StorageLocation = typeof storageLocations.$inferSelect;
export type InventoryCategory = typeof inventoryCategories.$inferSelect;
export type InventoryItem = typeof inventoryItems.$inferSelect;
export type NewInventoryItem = typeof inventoryItems.$inferInsert;
export type InventoryItemVariant = typeof inventoryItemVariants.$inferSelect;
export type InventoryReservation = typeof inventoryReservations.$inferSelect;
export type InventoryReservationStatus = (typeof inventoryReservationStatusEnum.enumValues)[number];
