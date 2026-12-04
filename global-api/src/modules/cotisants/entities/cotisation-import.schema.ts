import { boolean, integer, jsonb, pgEnum, pgTable, text } from "drizzle-orm/pg-core";
import { baseColumns } from "@common/database/base-columns";
import { user } from "@common/auth/entities/user.schema";

/**
 * Where an import is up to.
 *
 * No DRAFT state: an import row only exists once a mapping has been confirmed
 * and the rows are persisted, so it is born in REVIEWING. (The approved plan
 * listed a DRAFT; it turned out to be unreachable, and an unreachable state is
 * worse than a plan deviation because everything downstream has to handle it.)
 */
export const cotisationImportStatusEnum = pgEnum("cotisation_import_status", [
  "REVIEWING",
  "COMMITTING",
  "DONE",
]);

/**
 * One import of a paper cotisation sheet.
 *
 * The rentrée was collected on paper because Authentik, the servers and the
 * network all failed at once. Roughly 300 payments exist only in a spreadsheet,
 * and this is the staging area between that file and `cotisants`.
 *
 * It is a staging area rather than a one-shot upload because the review is the
 * expensive part. Since the school addresses broke there is no derivable email,
 * so name + promotion is the only real key and most rows need a human decision.
 * Persisting that decision means the reviewer can stop and come back, the commit
 * can be re-run for only the rows that failed, and there is a record of who
 * decided what.
 */
export const cotisationImports = pgTable("cotisation_imports", {
  ...baseColumns,

  /** Human label, e.g. "Cotisations rentrée 2026". */
  label: text("label").notNull(),
  /** Original file name, so two imports are tellable apart. */
  sourceFilename: text("source_filename"),

  /** The mandate every cotisation in this file is recorded against. */
  mandateYear: text("mandate_year").notNull(),

  /** The confirmed column mapping, kept so a re-parse reproduces this run. */
  mapping: jsonb("mapping").notNull().default({}),

  status: cotisationImportStatusEnum("status").notNull().default("REVIEWING"),

  /** Denormalised row count, so the list page needs no per-row aggregate. */
  rowCount: integer("row_count").notNull().default(0),

  /**
   * The kill switch on the mobile "réclamer ma cotisation" path.
   *
   * That path lets a student attach an unclaimed ghost from this file to their
   * own account by proving the phone number they gave at the desk. It is
   * student-facing, so it needs a switch that closes it after the rentrée
   * without a deploy.
   *
   * OFF by default: an import is never claimable merely because it was uploaded.
   */
  selfClaimEnabled: boolean("self_claim_enabled").notNull().default(false),

  importedBy: text("imported_by").references(() => user.id, { onDelete: "set null" }),
});

export type CotisationImport = typeof cotisationImports.$inferSelect;
export type NewCotisationImport = typeof cotisationImports.$inferInsert;
