import { pgTable, pgEnum, text } from "drizzle-orm/pg-core";
import { baseColumns } from "@common/database/base-columns";

/**
 * Which legal document a row holds. The values are the public URL slugs (used
 * verbatim in the API path, the dashboard route and the mobile route) so no
 * slug↔enum mapping is needed anywhere — same convention as
 * `info_content_collection`:
 *  - privacy-policy → "Politique de confidentialité"
 *  - terms          → "Conditions générales d'utilisation"
 *  - legal-notice   → "Mentions légales"
 *
 * Only `privacy-policy` has content today (the stores require one). The other
 * two are declared up front purely so adding them later is an INSERT rather than
 * a migration — nothing surfaces a document whose body is still empty.
 */
export const legalDocumentSlugEnum = pgEnum("legal_document_slug", [
  "privacy-policy",
  "terms",
  "legal-notice",
]);

/**
 * A BDE-authored legal document, rendered as markdown inside the mobile app.
 * One row per slug; the row is created on first save.
 *
 * There is deliberately no `isPublished` flag — a legal document with an empty
 * body simply doesn't exist yet, and `body <> ''` is the one condition that
 * cannot drift out of sync with reality. `updatedAt` (from `baseColumns`) is the
 * "Dernière mise à jour" date shown to students, so every save is a republish.
 *
 * The same text is also served on bde.insahdf.fr, copied over by hand — the two
 * are NOT wired together, which is why the dashboard editor nags about it after
 * every save.
 */
export const legalDocuments = pgTable("legal_documents", {
  ...baseColumns,
  slug: legalDocumentSlugEnum("slug").notNull().unique(),
  title: text("title").notNull().default(""),
  /** Markdown body. Empty = not authored yet ⇒ hidden from students. */
  body: text("body").notNull().default(""),
  updatedBy: text("updated_by"),
});

export type LegalDocument = typeof legalDocuments.$inferSelect;
export type NewLegalDocument = typeof legalDocuments.$inferInsert;
