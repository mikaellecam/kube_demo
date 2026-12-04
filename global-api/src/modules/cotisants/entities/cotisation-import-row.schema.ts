import {
  date,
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
import { user } from "@common/auth/entities/user.schema";
import { students } from "@modules/students/entities/student.schema";
import { cotisantPaymentMethodEnum, cotisationTypeEnum, cotisants } from "./cotisant.schema";
import { cotisationImports } from "./cotisation-import.schema";

/** What the reviewer decided to do with a line. */
export const cotisationImportDecisionEnum = pgEnum("cotisation_import_decision", [
  "PENDING",
  "ATTACH",
  "CREATE",
  "SKIP",
]);

/** What actually happened when the line was committed. */
export const cotisationImportOutcomeEnum = pgEnum("cotisation_import_outcome", [
  "PENDING",
  "IMPORTED",
  "DUPLICATE",
  "SKIPPED",
  "FAILED",
]);

/**
 * One line of the paper sheet, with the candidates it matched and the decision
 * a human made about it.
 *
 * No `baseColumns`: these rows are bulk-inserted and hard
 * deleted rather than soft deleted. This is nominative data about people who
 * never signed up for anything, held only as long as the import is being worked
 * through, and `DELETE /cotisants/imports/:id/purge` is how it goes away.
 */
export const cotisationImportRows = pgTable(
  "cotisation_import_rows",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    importId: uuid("import_id")
      .notNull()
      .references(() => cotisationImports.id, { onDelete: "cascade" }),

    sheetName: text("sheet_name").notNull(),
    /** The line number as a human reads it in Excel, for reconciling by eye. */
    sourceRow: integer("source_row").notNull(),
    /** The untouched row, so a disputed value can be checked against the file. */
    raw: jsonb("raw").notNull().default({}),

    // Parsed, and correctable by the reviewer.
    firstName: text("first_name").notNull(),
    lastName: text("last_name").notNull(),
    promotion: text("promotion"),
    phone: text("phone"),
    paymentMethod: cotisantPaymentMethodEnum("payment_method"),
    cotisationType: cotisationTypeEnum("cotisation_type"),
    /**
     * Resolved from the file's date sections, never from the clock. It picks the
     * treasury batch and the dated ledger line, so a row without one blocks the
     * commit rather than defaulting to today.
     */
    paidOn: date("paid_on"),
    /**
     * Only ever set by a human who knows the address.
     *
     * A DERIVED address must never land here. `students.school_email` is the
     * resolver's matching key, and an address nobody proved lets the real owner
     * fuse onto this record later.
     */
    schoolEmail: text("school_email"),

    /** Scored matches, snapshotted at parse time so the queue is stable. */
    candidates: jsonb("candidates").notNull().default([]),
    /** Values the parser could not read, shown to the reviewer. */
    warnings: jsonb("warnings").notNull().default([]),

    decision: cotisationImportDecisionEnum("decision").notNull().default("PENDING"),
    decidedStudentId: uuid("decided_student_id").references(() => students.id, {
      onDelete: "set null",
    }),
    decidedBy: text("decided_by").references(() => user.id, { onDelete: "set null" }),
    decidedAt: timestamp("decided_at", { withTimezone: true }),

    outcome: cotisationImportOutcomeEnum("outcome").notNull().default("PENDING"),
    cotisantId: uuid("cotisant_id").references(() => cotisants.id, { onDelete: "set null" }),
    error: text("error"),

    /**
     * Failed attempts on the mobile self-claim, and the account that succeeded.
     *
     * The claim is a student-facing path onto somebody else's payment record, so
     * it is capped: after `MAX_CLAIM_ATTEMPTS` this line stops answering and can
     * only be resolved by a BDI. `claimed_by_user_id` makes a second success
     * impossible.
     */
    claimAttempts: integer("claim_attempts").notNull().default(0),
    claimedByUserId: text("claimed_by_user_id").references(() => user.id, {
      onDelete: "set null",
    }),

    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => ({
    uniqSourceRow: uniqueIndex("cotisation_import_rows_source_uniq").on(
      t.importId,
      t.sheetName,
      t.sourceRow,
    ),
    idxDecision: index("cotisation_import_rows_decision_idx").on(t.importId, t.decision),
    idxOutcome: index("cotisation_import_rows_outcome_idx").on(t.importId, t.outcome),
  }),
);

export type CotisationImportRow = typeof cotisationImportRows.$inferSelect;
export type NewCotisationImportRow = typeof cotisationImportRows.$inferInsert;
