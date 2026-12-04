import { pgTable, uuid, text, boolean, integer, jsonb, index } from "drizzle-orm/pg-core";
import { baseColumns } from "@common/database/base-columns";
import { contactCategories } from "./contact-category.schema";

/**
 * The typed field blocks an entry carries — a dynamic, ordered list stored as
 * jsonb so the type union can grow without a migration (same pattern as the
 * events `formSchema`). Each block renders on the mobile detail page as an action
 * row: PHONE → Appeler (`tel:`), EMAIL → `mailto:`, WEBSITE → open link, LOCATION
 * → in-app carte (when `placeId` is set) or native maps (the `value` address),
 * HOURS / TEXT → plain text. Validated by `services/contact-fields.ts` on write.
 */
export type ContactFieldType = "PHONE" | "EMAIL" | "WEBSITE" | "LOCATION" | "HOURS" | "TEXT";

export interface ContactField {
  id: string;
  type: ContactFieldType;
  /** Optional caption ("Bureau des inscriptions", …); the app falls back to a per-type default. */
  label?: string;
  /** The phone / email / URL / address / hours / free text. */
  value: string;
  /** LOCATION only — links an on-campus carte place (else `value` opens native maps). */
  placeId?: string;
}

/**
 * One "question" in a category — the student-voiced hook ("J'ai perdu ma carte
 * étudiante"), opening a detail page rendered from `fields`. In an EMERGENCY
 * category the entry is a call card: `question` is the label and `fields` carries
 * the PHONE. `sortOrder` drives the manual order; only published rows reach
 * students.
 */
export const contactEntries = pgTable(
  "contact_entries",
  {
    ...baseColumns,
    categoryId: uuid("category_id")
      .notNull()
      .references(() => contactCategories.id, { onDelete: "restrict" }),
    question: text("question").notNull(),
    fields: jsonb("fields").$type<ContactField[]>().notNull().default([]),
    sortOrder: integer("sort_order").notNull().default(0),
    isPublished: boolean("is_published").notNull().default(true),
    createdBy: text("created_by"),
  },
  (t) => ({
    idxCategory: index("contact_entries_category_idx").on(
      t.categoryId,
      t.isPublished,
      t.deletedAt,
      t.sortOrder,
    ),
  }),
);

export type ContactEntry = typeof contactEntries.$inferSelect;
export type NewContactEntry = typeof contactEntries.$inferInsert;
