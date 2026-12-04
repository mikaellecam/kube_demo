import { index, integer, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { acDocuments } from "./ac-document.schema";

/**
 * The bytes behind a document, one row per upload.
 *
 * Replacing a file adds a version rather than overwriting one, so a statuts
 * amended at an AGE keeps the version that was in force before it. The current
 * version is `max(version)` per document, derived rather than denormalised onto
 * a `current_version_id` column: that column would be a second source of truth
 * for a question the data already answers, and it would make the two tables
 * mutually referential for no gain.
 *
 * No `deletedAt`. A version is an immutable fact about a file that was uploaded,
 * not an entity with a lifecycle; retiring a document soft-deletes the parent.
 * Nothing here ever deletes bytes either: the upload tree is append-only by
 * design (`FilesService.deleteFile` exists and is called nowhere, and the backup
 * scripts rely on that).
 */
export const acDocumentVersions = pgTable(
  "ac_document_versions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    documentId: uuid("document_id")
      .notNull()
      .references(() => acDocuments.id, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    /** The client's original name. Display only, never used on disk. */
    filename: text("filename").notNull(),
    /** Sniffed from the leading bytes, never the client's Content-Type. */
    mimeType: text("mime_type").notNull(),
    /** Bucket-relative, never names a storage root. */
    filePath: text("file_path").notNull(),
    fileSize: integer("file_size").notNull(),
    /** Why this version exists, e.g. "corrigé après l'AGE du 12 mars". */
    note: text("note"),
    uploadedBy: text("uploaded_by").notNull(),
    uploadedAt: timestamp("uploaded_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => ({
    uniqDocumentVersion: uniqueIndex("ac_document_versions_document_version_uniq").on(
      t.documentId,
      t.version,
    ),
    idxDocument: index("ac_document_versions_document_idx").on(t.documentId),
  }),
);

export type AcDocumentVersion = typeof acDocumentVersions.$inferSelect;
export type NewAcDocumentVersion = typeof acDocumentVersions.$inferInsert;
