import {
  decimal,
  index,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { relations, sql } from "drizzle-orm";
import { baseColumns } from "@common/database/base-columns";
import { events } from "@modules/events/entities/event.schema";
import { students } from "@modules/students/entities/student.schema";
import { paymentMethodEnum } from "@modules/treasury/transactions/entities/transaction.schema";

/**
 * Encaissements at an event permanence: the table a BDE crew sits at after a
 * shotgun, where the students who won a spot come and pay for it.
 *
 * Three facts, in order: who is entitled to pay (`permanence_participants`),
 * when the table was staffed (`permanence_sessions`), and who actually paid
 * (`permanence_payments`). The event itself is only a container, so nothing
 * here writes to `events`.
 *
 * Deliberately NOT built on `event_registrations`: the first real case is a
 * shotgun that ran off-platform on a spreadsheet, and an imported list must not
 * masquerade as registrations the students made themselves.
 *
 * Reuses `paymentMethodEnum` from the transactions module rather than the
 * cotisant one, which carries an OTHER value with no counterpart in the ledger
 * enum. That single choice removes the whole PAYMENT_METHOD_MAP translation
 * layer `CotisationBatchesService` needs.
 */

/**
 * An imported participant's standing in the off-platform shotgun. Informational:
 * a waitlisted person who is let in still pays through the same path, so this
 * never gates anything.
 */
export const permanenceParticipantStatusEnum = pgEnum("permanence_participant_status", [
  "ACCEPTED",
  "WAITLIST",
]);

/**
 * One person entitled to pay for a spot at this event.
 *
 * `studentId` is NULLABLE and that is load-bearing. The import matches nothing
 * and creates nobody: an imported row is a name, a surname and a promo. Creating
 * `students` rows in bulk is what makes `cotisation-import.controller.ts`
 * `@BdiOnly()`, and this surface has to stay open to any BDE staff holding the
 * stand. Linking a participant to a real student record is a later, optional,
 * one-row PATCH.
 *
 * `expectedAmount` is snapshotted per row at import from the price the importer
 * types once, rather than read from a per-event setting. Same reasoning as
 * `cotisants.amount`: history must not move when somebody edits a price later.
 */
export const permanenceParticipants = pgTable(
  "permanence_participants",
  {
    ...baseColumns,
    eventId: uuid("event_id")
      .notNull()
      .references(() => events.id, { onDelete: "cascade" }),
    /** Null until somebody attaches this line to an account. See the doc above. */
    studentId: uuid("student_id").references(() => students.id, { onDelete: "restrict" }),
    firstName: text("first_name").notNull(),
    lastName: text("last_name").notNull(),
    promotion: text("promotion"),
    status: permanenceParticipantStatusEnum("status").notNull().default("ACCEPTED"),
    /** What this person is expected to hand over, in EUR. */
    expectedAmount: decimal("expected_amount", { precision: 10, scale: 2 }),
    notes: text("notes"),
    createdBy: text("created_by").notNull(),
  },
  (t) => ({
    /**
     * Only covers rows that HAVE been attached to a student. Name-only rows
     * dedupe on nothing here, so `PermanencesService.commitImport` compares
     * normalized names itself before inserting. Without that, re-running an
     * import silently doubles the list.
     */
    onePerStudent: uniqueIndex("permanence_participants_event_student_uniq")
      .on(t.eventId, t.studentId)
      .where(sql`"student_id" IS NOT NULL AND "deleted_at" IS NULL`),
    idxEvent: index("permanence_participants_event_idx").on(t.eventId, t.lastName),
  }),
);

/**
 * One sitting at the table.
 *
 * Opened implicitly by the first payment rather than by a button, so every
 * payment belongs to a session and the treasurer has exactly one queue to read.
 *
 * Closed LAZILY: there is no scheduler in this API, and the premise of the
 * feature is that the crew forgets to close anything. `settleStale` stamps
 * `closedAt` an hour after the last payment, and is called from the treasurer's
 * queue read as well as from the permanence pages, because that is the one read
 * guaranteed to happen when the crew has gone home.
 */
export const permanenceSessions = pgTable(
  "permanence_sessions",
  {
    ...baseColumns,
    eventId: uuid("event_id")
      .notNull()
      .references(() => events.id, { onDelete: "cascade" }),
    openedAt: timestamp("opened_at", { withTimezone: true }).defaultNow().notNull(),
    openedBy: text("opened_by").notNull(),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    /** The closing login, or "system:permanence" when the lazy auto-close did it. */
    closedBy: text("closed_by"),
    /** Stamped by the treasury module once the session reaches compta détaillée. */
    importedAt: timestamp("imported_at", { withTimezone: true }),
    importedBy: text("imported_by"),
  },
  (t) => ({
    /**
     * The load-bearing constraint: at most one OPEN session per event. Closing
     * frees the slot, so "open the next one" needs no extra bookkeeping, and two
     * staffers taking a payment at the same instant cannot fork two sessions.
     * Same trick as `cotisation_batches_open_uniq`.
     */
    uniqOpen: uniqueIndex("permanence_sessions_open_uniq")
      .on(t.eventId)
      .where(sql`"closed_at" IS NULL AND "deleted_at" IS NULL`),
    idxEvent: index("permanence_sessions_event_idx").on(t.eventId, t.openedAt),
  }),
);

/**
 * One student handing over money, once.
 *
 * `amount` may differ from the participant's `expectedAmount` (a reduced rate, a
 * rounding, a deal struck at the table). The deviation is deliberate and is why
 * `notes` exists: the treasurer reviews every line before it reaches compta, and
 * a delta with no explanation is the thing they need to see.
 */
export const permanencePayments = pgTable(
  "permanence_payments",
  {
    ...baseColumns,
    sessionId: uuid("session_id")
      .notNull()
      .references(() => permanenceSessions.id, { onDelete: "restrict" }),
    participantId: uuid("participant_id")
      .notNull()
      .references(() => permanenceParticipants.id, { onDelete: "restrict" }),
    amount: decimal("amount", { precision: 10, scale: 2 }).notNull(),
    paymentMethod: paymentMethodEnum("payment_method").notNull(),
    paidAt: timestamp("paid_at", { withTimezone: true }).defaultNow().notNull(),
    /** The login that took the money. The whole accountability story for a grant-less surface. */
    recordedBy: text("recorded_by").notNull(),
    notes: text("notes"),
  },
  (t) => ({
    /**
     * Anti-double-charge: one ACTIVE payment per participant, ever. Voiding a
     * payment soft-deletes it and frees the slot, which is how a mistyped method
     * or amount is corrected while the session is still open.
     */
    onePerParticipant: uniqueIndex("permanence_payments_participant_uniq")
      .on(t.participantId)
      .where(sql`"deleted_at" IS NULL`),
    idxSession: index("permanence_payments_session_idx").on(t.sessionId),
  }),
);

export const permanenceParticipantsRelations = relations(permanenceParticipants, ({ one }) => ({
  event: one(events, {
    fields: [permanenceParticipants.eventId],
    references: [events.id],
  }),
  student: one(students, {
    fields: [permanenceParticipants.studentId],
    references: [students.id],
  }),
}));

export const permanenceSessionsRelations = relations(permanenceSessions, ({ one, many }) => ({
  event: one(events, {
    fields: [permanenceSessions.eventId],
    references: [events.id],
  }),
  payments: many(permanencePayments),
}));

export const permanencePaymentsRelations = relations(permanencePayments, ({ one }) => ({
  session: one(permanenceSessions, {
    fields: [permanencePayments.sessionId],
    references: [permanenceSessions.id],
  }),
  participant: one(permanenceParticipants, {
    fields: [permanencePayments.participantId],
    references: [permanenceParticipants.id],
  }),
}));

export type PermanenceParticipant = typeof permanenceParticipants.$inferSelect;
export type NewPermanenceParticipant = typeof permanenceParticipants.$inferInsert;
export type PermanenceSession = typeof permanenceSessions.$inferSelect;
export type PermanencePayment = typeof permanencePayments.$inferSelect;
