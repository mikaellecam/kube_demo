import {
  pgTable,
  text,
  boolean,
  integer,
  jsonb,
  doublePrecision,
  index,
  uniqueIndex,
  check,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { baseColumns } from "@common/database/base-columns";

/**
 * One deal from a partner.
 *
 * `code` is nullable on purpose: a good share of BDE partnerships are "show your
 * BDE card at the till", with no code at all. The mobile card renders those as a
 * plain label with no ticket box.
 *
 * Dates are plain `YYYY-MM-DD` strings, not timestamps — an offer runs for a day,
 * not for an instant, and a timezone on "valable jusqu'au 30 juin" would only
 * ever be a source of off-by-one. The read layer drops offers whose window has
 * closed; nothing is deleted, so reopening one is an edit away.
 */
export interface PartnerOffer {
  /** Stable across edits so the dashboard builder can reorder without churn. */
  id: string;
  /** "-15% en magasin" */
  label: string;
  code: string | null;
  /** One line of conditions ("hors soldes, sur présentation de la carte"). */
  details?: string;
  startsAt?: string;
  endsAt?: string;
}

/**
 * A brand the BDE has a partnership with. BDE-authored, immediate/unmoderated
 * (the `partenaires` grant — same model as info-content), soft-deleted by
 * convention, manually ordered.
 *
 * `offers` is jsonb rather than a second table for the same reason
 * `contact_entries.fields` is: one to three rows per partner, only ever read
 * through their parent, never queried across partners. See
 * `services/partner-offers.ts` for the write-time validator.
 *
 * `cotisantsOnly` gates the promo CODE, never the partner: a non-cotisant still
 * sees the brand, the description and what the deal is, which is the whole point
 * of showing them what a cotisation buys. The withholding happens server-side in
 * `PartnersService` — see `codeLocked` on the public DTO.
 *
 * The address is optional and moves as a whole: label and point come from the
 * same pick in the colocs geocoder, so a partner with one has a pin on the carte.
 * Not a `places` row, for the reason colocs are not (see the Carte doc page): the
 * app merges partners into the map itself.
 */
export const partners = pgTable(
  "partners",
  {
    ...baseColumns,
    name: text("name").notNull(),
    /** Relative `/api/application/partner-images/<uuid>.webp`, never absolute. */
    logoUrl: text("logo_url"),
    description: text("description").notNull().default(""),
    websiteUrl: text("website_url"),
    /** Geocoded label, e.g. "12 Rue de Famars 59300 Valenciennes". */
    addressLabel: text("address_label"),
    lat: doublePrecision("lat"),
    lng: doublePrecision("lng"),
    cotisantsOnly: boolean("cotisants_only").notNull().default(false),
    offers: jsonb("offers").$type<PartnerOffer[]>().notNull().default([]),
    sortOrder: integer("sort_order").notNull().default(0),
    isPublished: boolean("is_published").notNull().default(true),
    createdBy: text("created_by"),
  },
  (t) => ({
    idxList: index("partners_list_idx").on(t.isPublished, t.deletedAt, t.sortOrder),
    // Active rows only, so archiving a partner frees its name for a re-signing.
    uniqName: uniqueIndex("partners_name_uniq")
      .on(t.name)
      .where(sql`"deleted_at" IS NULL`),
    // A label without its point (or the reverse) would be a pin nobody can place.
    addressWholeChk: check(
      "partners_address_whole_chk",
      sql`("address_label" IS NULL) = ("lat" IS NULL) AND ("lat" IS NULL) = ("lng" IS NULL)`,
    ),
  }),
);

export type Partner = typeof partners.$inferSelect;
export type NewPartner = typeof partners.$inferInsert;
