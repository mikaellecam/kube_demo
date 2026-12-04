import {
  pgTable,
  text,
  timestamp,
  uuid,
  pgEnum,
  index,
  uniqueIndex,
  decimal,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { user } from "@common/auth/entities/user.schema";
import { students } from "@modules/students/entities/student.schema";

/**
 * Method used to pay the cotisation. V0 spec §7.4.
 * V1 adds richer transaction linking; for V0 this is informational.
 */
export const cotisantPaymentMethodEnum = pgEnum("cotisant_payment_method", [
  "CARTE",
  "VIREMENT",
  "LYDIA",
  "SUMUP",
  "ESPECES",
  "OTHER",
]);

export const cotisationTypeEnum = pgEnum("cotisation_type", ["FULL", "DEMI"]);

/**
 * The BDE cotisation payment ledger. One row per (student, BDE mandate). The
 * row records that a specific student paid the BDE cotisation for that
 * mandate; A&C membership is tracked separately in `org_memberships`.
 *
 * The cotisation is *required* if the student is on any A&C roster but is
 * also valid on its own — students who aren't in any club still cotise for
 * event-discount benefits. Do NOT couple it to `org_memberships`.
 *
 * Soft-deleted via `archived_at`; the unique `(student_id, mandate_year)`
 * index is partial on `archived_at IS NULL` so re-paying after archive is
 * allowed.
 */
export const cotisants = pgTable(
  "cotisants",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    studentId: uuid("student_id")
      .notNull()
      .references(() => students.id, { onDelete: "restrict" }),
    mandateYear: text("mandate_year").notNull(),
    // A cotisant row IS a recorded payment (counter flow) — two states only:
    // row exists = paid, no row = not paid. No "pending" state.
    paidAt: timestamp("paid_at", { withTimezone: true }).defaultNow().notNull(),
    paymentMethod: cotisantPaymentMethodEnum("payment_method"),
    cotisationType: cotisationTypeEnum("cotisation_type"),
    /**
     * What this cotisation was worth, snapshotted at creation from the price in
     * `app_settings`. Stored per row rather than joined at read time so a future
     * price change cannot silently restate past cotisations or the ledger lines
     * computed from them.
     *
     * Nullable only in principle: migration 0073 backfilled every existing row.
     */
    amount: decimal("amount", { precision: 10, scale: 2 }),
    /**
     * The compta détaillée batch this payment rolled up into. FK in SQL only
     * (`cotisants_batch_fk`, migration 0073), like `paid_via_transaction_id`,
     * to keep this module's schema from importing the treasury one.
     */
    batchId: uuid("batch_id"),
    paidViaTransactionId: uuid("paid_via_transaction_id"),
    recordedBy: text("recorded_by").references(() => user.id, { onDelete: "set null" }),
    notes: text("notes"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    /**
     * Added in migration 0099. Nullable rather than NOT NULL DEFAULT now():
     * stamping every existing cotisant with the migration date would be a
     * false claim indistinguishable from a true one.
     */
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow(),
    updatedBy: text("updated_by"),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
  },
  (table) => ({
    // Partial unique: one *active* cotisation per (student, mandate). Archived
    // rows don't block re-payment.
    uniqStudentMandate: uniqueIndex("cotisants_student_mandate_uniq")
      .on(table.studentId, table.mandateYear)
      .where(sql`"archived_at" IS NULL`),
    idxMandate: index("cotisants_mandate_idx").on(table.mandateYear),
    idxBatch: index("cotisants_batch_idx").on(table.batchId),
  }),
);

export type Cotisant = typeof cotisants.$inferSelect;
export type NewCotisant = typeof cotisants.$inferInsert;
