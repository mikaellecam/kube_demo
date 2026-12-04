import { index, pgEnum, pgTable, text, uuid } from "drizzle-orm/pg-core";
import { baseColumns } from "@common/database/base-columns";
import { students } from "@modules/students/entities/student.schema";

/** What the report is about (mobile "Signaler un problème" dropdown). */
export const problemReportCategoryEnum = pgEnum("problem_report_category", [
  "BUG",
  "QUESTION",
  "AUTRE",
]);

/** Triage status, set from the dashboard. No in-app back-and-forth (yet). */
export const problemReportStatusEnum = pgEnum("problem_report_status", [
  "OPEN",
  "IN_PROGRESS",
  "RESOLVED",
]);

/**
 * Student-submitted problem reports — a minimal in-DB ticketing system rather
 * than an email each, and that stays true now that `common/mail` exists: this is
 * the one student-facing route deliberately open to an unverified account (it is
 * how somebody reports that verification itself is broken), so it is exactly the
 * endpoint that must not be able to spend the Brevo quota. The report links to
 * the submitter's `students` row so the BDE can contact them; PII is NOT copied
 * here, it's resolved from the student at view time. `reported_by` / `handled_by`
 * hold auth user ids (no FK — the user table name is reserved).
 */
export const problemReports = pgTable(
  "problem_reports",
  {
    ...baseColumns,
    studentId: uuid("student_id").references(() => students.id, { onDelete: "set null" }),
    reportedBy: text("reported_by"),
    category: problemReportCategoryEnum("category").notNull(),
    message: text("message").notNull(),
    status: problemReportStatusEnum("status").notNull().default("OPEN"),
    handledBy: text("handled_by"),
    handledNotes: text("handled_notes"),
    /** Optional debug blob from the app (version, platform). */
    appContext: text("app_context"),
  },
  (t) => ({
    idxStatus: index("problem_reports_status_idx").on(t.status),
    idxStudent: index("problem_reports_student_idx").on(t.studentId),
  }),
);

export type ProblemReport = typeof problemReports.$inferSelect;
export type NewProblemReport = typeof problemReports.$inferInsert;
