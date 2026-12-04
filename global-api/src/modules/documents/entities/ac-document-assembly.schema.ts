import { index, pgTable, primaryKey, timestamp, uuid } from "drizzle-orm/pg-core";
import { acDocuments } from "./ac-document.schema";
import { acAssemblies } from "./ac-assembly.schema";

/**
 * Which assemblées a document was presented at.
 *
 * Many-to-many on purpose: a bilan financier presented at both an AGO and a
 * later AGE is ONE document shown twice, not two copies. Modelling it as a link
 * is what makes "copy this document to another assemblée" free, with no second
 * row, no second file on disk, and no way for the two to drift apart.
 */
export const acDocumentAssemblies = pgTable(
  "ac_document_assemblies",
  {
    documentId: uuid("document_id")
      .notNull()
      .references(() => acDocuments.id, { onDelete: "cascade" }),
    assemblyId: uuid("assembly_id")
      .notNull()
      .references(() => acAssemblies.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => ({
    pk: primaryKey({ name: "ac_document_assemblies_pk", columns: [t.documentId, t.assemblyId] }),
    idxAssembly: index("ac_document_assemblies_assembly_idx").on(t.assemblyId),
  }),
);

export type AcDocumentAssembly = typeof acDocumentAssemblies.$inferSelect;
export type NewAcDocumentAssembly = typeof acDocumentAssemblies.$inferInsert;
