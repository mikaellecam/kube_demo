import {
  boolean,
  check,
  index,
  pgEnum,
  pgTable,
  text,
  uuid,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { baseColumns } from "@common/database/base-columns";
import { organizations } from "@modules/organizations/entities/organization.schema";
import { acMandates } from "@modules/organizations/entities/ac-mandate.schema";
import { acDocumentCategories } from "./ac-document-category.schema";

/**
 * Whether a document belongs to a term of office or outlives every term.
 *
 * This is the ARCHIVAL axis and nothing else. Which assemblée a document was
 * presented at is a separate, many-to-many question answered by
 * `ac_document_assemblies`, so a procès verbal is MANDATE plus an assembly link
 * while the statuts are PERMANENT with no link at all.
 */
export const acDocumentScopeEnum = pgEnum("ac_document_scope", ["MANDATE", "PERMANENT"]);

/**
 * One filed document in an A&C's cabinet. The bytes live in
 * `ac_document_versions`; this row is the record that survives them.
 *
 * Archival is DERIVED, never stored: a MANDATE document is archived once its
 * mandate's `passationDate` has passed. There is no `archivedAt` column and no
 * job that sets one, for the same reason the charter status is derived, a stored
 * flag drifts from the date that decides it and nothing at runtime says so.
 *
 * The module is optional and unpoliced. Nothing here is validated by the BDE and
 * no category is mandatory; the one exception is the charter, whose signed PDF
 * is filed here like anything else and marked `systemLocked` so the org cannot
 * delete or recategorise the row its compliance hangs off.
 */
export const acDocuments = pgTable(
  "ac_documents",
  {
    ...baseColumns,
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    /** restrict, not cascade: archiving a category must never delete filings. */
    categoryId: uuid("category_id")
      .notNull()
      .references(() => acDocumentCategories.id, { onDelete: "restrict" }),
    /** Free label, meaningful only under the "autre" category. */
    customCategory: text("custom_category"),
    title: text("title").notNull(),
    description: text("description"),
    scope: acDocumentScopeEnum("scope").notNull(),
    mandateId: uuid("mandate_id").references(() => acMandates.id, { onDelete: "set null" }),
    /** Provenance breadcrumb when this row came from a copy or a mandate roll. */
    copiedFromId: uuid("copied_from_id").references((): AnyPgColumn => acDocuments.id, {
      onDelete: "set null",
    }),
    /** Owned by the charter workflow: the org may read it but not unfile it. */
    systemLocked: boolean("system_locked").notNull().default(false),
  },
  (t) => ({
    // A MANDATE document without a mandate would never archive; a PERMANENT one
    // with a mandate would archive despite being permanent. Both are silent
    // wrongness rather than errors, so pin them as a constraint.
    scopeMatchesMandate: check(
      "ac_documents_scope_mandate_chk",
      sql`("scope" = 'MANDATE' AND "mandate_id" IS NOT NULL)
          OR ("scope" = 'PERMANENT' AND "mandate_id" IS NULL)`,
    ),
    idxOrg: index("ac_documents_org_idx").on(t.orgId, t.deletedAt),
    idxOrgMandate: index("ac_documents_org_mandate_idx").on(t.orgId, t.mandateId),
    idxOrgCategory: index("ac_documents_org_category_idx").on(t.orgId, t.categoryId),
  }),
);

export type AcDocument = typeof acDocuments.$inferSelect;
export type NewAcDocument = typeof acDocuments.$inferInsert;
