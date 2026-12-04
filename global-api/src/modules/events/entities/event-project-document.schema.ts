import {
  boolean,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { baseColumns } from "@common/database/base-columns";
import { eventProjects } from "./event-project.schema";

/**
 * FILE: uploaded bytes, in `event_project_document_versions` (GENERAL-165).
 * WRITTEN: written in the dashboard's word processor (GENERAL-166); the content
 * lives on this row as TipTap/ProseMirror JSON and it has no versions.
 */
export const eventProjectDocumentKindEnum = pgEnum("event_project_document_kind", [
  "FILE",
  "WRITTEN",
]);

/** A TipTap document: `{ type: "doc", content: [...] }`. Never HTML. */
export interface WrittenContent {
  type: "doc";
  content?: unknown[];
}

/**
 * A file filed in an event project (GENERAL-165): a contract, a venue agreement,
 * a quote, a budget sheet. The bytes live in `event_project_document_versions`;
 * this row is the record that survives them. Modelled on `ac_documents`.
 *
 * `restricted` narrows who sees it to the bureau and the project's responsables
 * (contract amounts, personal phone numbers). Enforced in the service, in lists,
 * downloads, the corbeille and the activity feed alike, never only in the UI.
 *
 * `category` is free text with suggestions rather than a managed list: a project
 * files a handful of documents, and its folders are copied with it to the next
 * edition.
 */
export const eventProjectDocuments = pgTable(
  "event_project_documents",
  {
    ...baseColumns,
    projectId: uuid("project_id")
      .notNull()
      .references(() => eventProjects.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    category: text("category"),
    description: text("description"),
    restricted: boolean("restricted").notNull().default(false),
    /** Every row before GENERAL-166 was an upload, so FILE is their true value. */
    kind: eventProjectDocumentKindEnum("kind").notNull().default("FILE"),
    /** WRITTEN only. Rendered through the editor's schema, so unknown nodes drop out. */
    content: jsonb("content").$type<WrittenContent>(),
    /**
     * WRITTEN only: bumped on every content save. A save names the revision it
     * started from, and a different current one is a conflict, not an overwrite.
     */
    revision: integer("revision").notNull().default(0),
    /** Who saved the content last and when: what folds autosaves into one feed line. */
    contentUpdatedBy: text("content_updated_by"),
    contentUpdatedAt: timestamp("content_updated_at", { withTimezone: true }),
    createdBy: text("created_by").notNull(),
  },
  (t) => ({
    idxProject: index("event_project_documents_project_idx").on(t.projectId, t.deletedAt),
  }),
);

/**
 * The bytes behind a project document, one row per upload. Same rules as
 * `ac_document_versions`: a new file adds a version instead of overwriting, the
 * current one is `max(version)`, there is no `deletedAt`, and nothing ever
 * deletes the stored bytes (the upload tree is append-only).
 */
export const eventProjectDocumentVersions = pgTable(
  "event_project_document_versions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    documentId: uuid("document_id")
      .notNull()
      .references(() => eventProjectDocuments.id, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    /** The client's original name. Display only, never used on disk. */
    filename: text("filename").notNull(),
    /** Sniffed from the leading bytes, never the client's Content-Type. */
    mimeType: text("mime_type").notNull(),
    /** Bucket-relative, never names a storage root. */
    filePath: text("file_path").notNull(),
    fileSize: integer("file_size").notNull(),
    note: text("note"),
    uploadedBy: text("uploaded_by").notNull(),
    uploadedAt: timestamp("uploaded_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => ({
    uniqDocumentVersion: uniqueIndex("event_project_document_versions_document_version_uniq").on(
      t.documentId,
      t.version,
    ),
  }),
);

export type EventProjectDocument = typeof eventProjectDocuments.$inferSelect;
export type EventProjectDocumentKind = (typeof eventProjectDocumentKindEnum.enumValues)[number];
export type EventProjectDocumentVersion = typeof eventProjectDocumentVersions.$inferSelect;
