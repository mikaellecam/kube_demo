import { pgTable, pgEnum, text, boolean, integer, index } from "drizzle-orm/pg-core";
import { baseColumns } from "@common/database/base-columns";

/**
 * How a category renders in the app:
 *  - EMERGENCY → pinned at the top of "À qui m'adresser ?" as inline one-tap call
 *    cards (label + phone + Appeler), no detail page — fast path for safety.
 *  - STANDARD  → a section of question rows, each opening a detail page.
 */
export const contactCategoryKindEnum = pgEnum("contact_category_kind", ["EMERGENCY", "STANDARD"]);

/**
 * A section of the "À qui m'adresser ?" help directory (e.g. "Urgences &
 * sécurité", "Santé & bien-être"). BDE-authored, immediate / unmoderated (the
 * `application` grant — same model as info-content). `kind` drives the mobile
 * rendering; `sortOrder` the manual order (EMERGENCY categories are surfaced
 * first regardless). Only published rows reach students.
 */
export const contactCategories = pgTable(
  "contact_categories",
  {
    ...baseColumns,
    label: text("label").notNull(),
    kind: contactCategoryKindEnum("kind").notNull().default("STANDARD"),
    sortOrder: integer("sort_order").notNull().default(0),
    isPublished: boolean("is_published").notNull().default(true),
    createdBy: text("created_by"),
  },
  (t) => ({
    idxOrder: index("contact_categories_order_idx").on(t.isPublished, t.deletedAt, t.sortOrder),
  }),
);

export type ContactCategory = typeof contactCategories.$inferSelect;
export type NewContactCategory = typeof contactCategories.$inferInsert;
