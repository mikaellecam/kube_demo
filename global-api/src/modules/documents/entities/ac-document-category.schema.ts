import { boolean, index, integer, pgTable, text, uniqueIndex } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { baseColumns } from "@common/database/base-columns";

/**
 * The BDE-curated list of document types offered when an A&C files something
 * (Bilan humain, Bilan financier, Statuts, ...). Curated, not imposed: the
 * Documents module is optional and unpoliced, and this list only exists so an
 * association filing its paperwork does not have to invent the vocabulary.
 *
 * Modelled on `place_categories`: `slug` is the immutable key code branches on,
 * `name` is the display string a BDE member may rename freely. Archiving a
 * category drops it out of the pickers while existing documents keep pointing at
 * it, which is why `ac_documents.category_id` is ON DELETE restrict.
 *
 * `isSystem` marks the two rows code depends on ("charte", which the charter
 * workflow files into, and "autre", the catch-all that pairs with
 * `ac_documents.customCategory`). Neither may be deleted.
 */
export const acDocumentCategories = pgTable(
  "ac_document_categories",
  {
    ...baseColumns,
    name: text("name").notNull(),
    slug: text("slug").notNull(),
    description: text("description"),
    sortOrder: integer("sort_order").notNull().default(0),
    isSystem: boolean("is_system").notNull().default(false),
  },
  (t) => ({
    // The slug is the immutable key: globally unique, even across archives.
    uniqSlug: uniqueIndex("ac_document_categories_slug_uniq").on(t.slug),
    // The display name is unique among active rows only.
    uniqName: uniqueIndex("ac_document_categories_name_uniq")
      .on(t.name)
      .where(sql`"deleted_at" IS NULL`),
    idxSort: index("ac_document_categories_sort_idx").on(t.sortOrder),
  }),
);

/** Slugs the application itself depends on. Seeded by migration 0079. */
export const CHARTER_CATEGORY_SLUG = "charte";
export const OTHER_CATEGORY_SLUG = "autre";
/** Not a system row, but the Accueil task "Déposer vos statuts" ticks on it. */
export const STATUTS_CATEGORY_SLUG = "statuts";

export type AcDocumentCategory = typeof acDocumentCategories.$inferSelect;
export type NewAcDocumentCategory = typeof acDocumentCategories.$inferInsert;
