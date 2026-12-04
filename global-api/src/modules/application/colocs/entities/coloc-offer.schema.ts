import {
  date,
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
import { colocs } from "./coloc.schema";

/** Rotation complète (the whole coloc changes hands) or place à combler (one room). */
export const colocOfferKindEnum = pgEnum("coloc_offer_kind", ["FULL_ROTATION", "ROOM_TO_FILL"]);

/**
 * "We are looking for n people from date X" (GENERAL-142). Structured fields
 * only, no free text, which is why an offer goes live without BDE validation.
 * One open offer per coloc: the owner edits it rather than stacking several.
 * Closing keeps the row (`closedAt`); the BDE may also delete it.
 */
export const colocOffers = pgTable(
  "coloc_offers",
  {
    ...baseColumns,
    colocId: uuid("coloc_id")
      .notNull()
      .references(() => colocs.id),
    places: integer("places").notNull(),
    availableFrom: date("available_from", { mode: "string" }).notNull(),
    kind: colocOfferKindEnum("kind").notNull(),
    createdBy: text("created_by"),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    closedBy: text("closed_by"),
  },
  (t) => ({
    oneOpenPerColoc: uniqueIndex("coloc_offers_one_open_uniq")
      .on(t.colocId)
      .where(sql`"closed_at" IS NULL AND "deleted_at" IS NULL`),
  }),
);

export type ColocOffer = typeof colocOffers.$inferSelect;
