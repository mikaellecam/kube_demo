import { index, jsonb, pgEnum, pgTable, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { relations, sql } from "drizzle-orm";
import { baseColumns } from "@common/database/base-columns";
import { events } from "./event.schema";
import { students } from "@modules/students/entities/student.schema";

/**
 * A student's registration state for an event.
 *   - REGISTERED  — provisional: window open, or closed but results not yet published.
 *   - CONFIRMED / WAITLISTED — the sealed-FCFS outcome, stamped at publish time.
 *     After publication a freed spot moves the head of the waitlist to CONFIRMED.
 *   - REJECTED    — owner-excluded, before or after publishing.
 *   - CANCELLED   — student withdrew; frees the slot (re-registration allowed
 *     until results are published).
 */
export const eventRegistrationStatusEnum = pgEnum("event_registration_status", [
  "REGISTERED",
  "CONFIRMED",
  "WAITLISTED",
  "REJECTED",
  "CANCELLED",
]);

/** Answers to the event's custom registration questions, keyed by field id. */
export type EventAnswers = Record<string, string | string[]>;

/**
 * One row per student registration. Allocation is sealed FCFS: `registeredAt`
 * (a server timestamp) is the only ordering key, so "who's in" is a pure
 * function computed at publish time — no live spot-contention races.
 */
export const eventRegistrations = pgTable(
  "event_registrations",
  {
    ...baseColumns,
    eventId: uuid("event_id")
      .notNull()
      .references(() => events.id, { onDelete: "cascade" }),
    studentId: uuid("student_id")
      .notNull()
      .references(() => students.id, { onDelete: "restrict" }),
    status: eventRegistrationStatusEnum("status").notNull().default("REGISTERED"),
    /** Sealed-FCFS ordering key — the server-stamped registration instant. */
    registeredAt: timestamp("registered_at", { withTimezone: true }).defaultNow().notNull(),
    /** Checked against the event's `formSchema`; null when it has no questions. */
    answers: jsonb("answers").$type<EventAnswers>(),
    /** Stamped when allocation/publish decides the outcome. */
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
  },
  (t) => ({
    // One active registration per (event, student); cancelling frees the slot,
    // so a student may re-register after withdrawing.
    oneActivePerStudent: uniqueIndex("event_registrations_one_active_uniq")
      .on(t.eventId, t.studentId)
      .where(sql`"status" <> 'CANCELLED' and "deleted_at" is null`),
    idxFcfs: index("event_registrations_fcfs_idx").on(t.eventId, t.registeredAt),
    idxStudent: index("event_registrations_student_idx").on(t.studentId),
    idxStatus: index("event_registrations_status_idx").on(t.eventId, t.status),
  }),
);

export const eventRegistrationsRelations = relations(eventRegistrations, ({ one }) => ({
  event: one(events, {
    fields: [eventRegistrations.eventId],
    references: [events.id],
  }),
  student: one(students, {
    fields: [eventRegistrations.studentId],
    references: [students.id],
  }),
}));

export type EventRegistration = typeof eventRegistrations.$inferSelect;
export type EventRegistrationStatus = (typeof eventRegistrationStatusEnum.enumValues)[number];
export type NewEventRegistration = typeof eventRegistrations.$inferInsert;
