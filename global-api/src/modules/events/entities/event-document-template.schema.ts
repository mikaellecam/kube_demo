import { integer, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { baseColumns } from "@common/database/base-columns";
import type { WrittenContent } from "./event-project-document.schema";

/**
 * The document templates every BDE member edits (GENERAL-167): a partnership
 * agreement, a vendor brief, a staff role sheet, meeting minutes. Shared by all
 * projects. Creating a document from one COPIES its content into a WRITTEN
 * `event_project_documents` row and fills the project's fields in, so editing
 * a template later never changes a document already made from it.
 *
 * Placeholders are plain text in the content: `{{titre}}`, `{{date}}`,
 * `{{lieu}}`, `{{responsables}}`, `{{type}}` (see `fillPlaceholders`). Same
 * revision rule as a written document: a save on a stale copy is a conflict.
 */
export const eventDocumentTemplates = pgTable("event_document_templates", {
  ...baseColumns,
  title: text("title").notNull(),
  description: text("description"),
  content: jsonb("content").$type<WrittenContent>().notNull(),
  revision: integer("revision").notNull().default(1),
  contentUpdatedBy: text("content_updated_by"),
  contentUpdatedAt: timestamp("content_updated_at", { withTimezone: true }),
  createdBy: text("created_by").notNull(),
});

export type EventDocumentTemplate = typeof eventDocumentTemplates.$inferSelect;
