import { pgTable, pgEnum, text, boolean, integer, index } from "drizzle-orm/pg-core";
import { baseColumns } from "@common/database/base-columns";

/**
 * Which menu section an item belongs to. The enum values are the public URL
 * slugs (used verbatim in the API paths, the dashboard routes and the mobile
 * routes) so no slug↔enum mapping is needed anywhere:
 *  - avantages        → "Mes avantages BDE"       (main menu)
 *  - guides           → "Guides de démarrage"      (main menu)
 *  - international     → "Étudiants internationaux" (main menu)
 *  - chants           → "Les chants de l'INSA HdF" (main menu)
 *  - pourquoi-cotiser → "Pourquoi cotiser ?"            (profile page)
 *  - avantages-carte  → "Les avantages de la carte BDE" (profile page)
 */
export const infoContentCollectionEnum = pgEnum("info_content_collection", [
  "avantages",
  "guides",
  "international",
  "chants",
  "pourquoi-cotiser",
  "avantages-carte",
]);

/**
 * A single BDE-authored info card shown in the mobile menu. Immediate /
 * unmoderated (authored directly by BDE staff with the `application` grant, no
 * validation pipeline — unlike the A&C `app_submissions`). Each item is a card
 * (title + optional subtitle / emoji / cover image) plus a markdown `body`
 * rendered as the detail page. `sortOrder` drives the manual card order; only
 * `isPublished` rows reach students.
 */
export const infoContentItems = pgTable(
  "info_content_items",
  {
    ...baseColumns,
    collection: infoContentCollectionEnum("collection").notNull(),
    /** Card heading (and the detail-page title). */
    title: text("title").notNull(),
    /** Optional one-line description shown under the title on the card. */
    subtitle: text("subtitle"),
    /** Optional emoji shown on the card when there is no cover image. */
    emoji: text("emoji"),
    /** Optional cover image (relative `/api/...` URL). */
    imageUrl: text("image_url"),
    /** Markdown detail-page body. */
    body: text("body").notNull().default(""),
    sortOrder: integer("sort_order").notNull().default(0),
    isPublished: boolean("is_published").notNull().default(true),
    createdBy: text("created_by"),
  },
  (t) => ({
    // The hot path: list one collection's visible cards in order.
    idxCollection: index("info_content_collection_idx").on(
      t.collection,
      t.isPublished,
      t.deletedAt,
      t.sortOrder,
    ),
  }),
);

export type InfoContentItem = typeof infoContentItems.$inferSelect;
export type NewInfoContentItem = typeof infoContentItems.$inferInsert;
