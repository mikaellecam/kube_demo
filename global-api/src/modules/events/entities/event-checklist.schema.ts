import { boolean, integer, pgTable, text, uuid } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { baseColumns } from "@common/database/base-columns";

/**
 * The regulatory checklist library (GENERAL-168), edited by every BDE member
 * without a deploy. An item applies to a project when every characteristic it
 * requires is ticked there (none means every project), and then becomes a task
 * labelled Réglementaire with the item's deadline relative to the event.
 *
 * Editing the library never rewrites existing projects: their tasks are copies.
 * "Mettre à jour la checklist" adds the items a project is missing.
 */
export const eventChecklistItems = pgTable("event_checklist_items", {
  ...baseColumns,
  title: text("title").notNull(),
  /** How to do it, whom to contact, which form. */
  instructions: text("instructions"),
  /** Relative to the project's start day, like task due dates: -21 is J-21. */
  dueOffsetDays: integer("due_offset_days"),
  requiredCharacteristicIds: uuid("required_characteristic_ids")
    .array()
    .notNull()
    .default(sql`'{}'::uuid[]`),
  /** The task cannot be marked done until a project document is linked to it. */
  requiresDocument: boolean("requires_document").notNull().default(false),
  sortOrder: integer("sort_order").notNull().default(0),
});

export type EventChecklistItem = typeof eventChecklistItems.$inferSelect;
