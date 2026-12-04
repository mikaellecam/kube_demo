import { index, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { relations, sql } from "drizzle-orm";
import { baseColumns } from "@common/database/base-columns";
import { events } from "./event.schema";
import { students } from "@modules/students/entities/student.schema";

/**
 * Attendance record written by the member-card event scanner. One row per
 * (event, student) — a check-in is a fact, so the scanner is idempotent and
 * a second scan reports "already checked in" (anti-passback) rather than a
 * duplicate. Only written when the door verdict is ALLOWED. `checkedInBy` is
 * the scanning staffer's better-auth user id (for the attendance roster).
 */
export const eventCheckIns = pgTable(
  "event_check_ins",
  {
    ...baseColumns,
    eventId: uuid("event_id")
      .notNull()
      .references(() => events.id, { onDelete: "cascade" }),
    studentId: uuid("student_id")
      .notNull()
      .references(() => students.id, { onDelete: "restrict" }),
    checkedInBy: text("checked_in_by").notNull(),
    checkedInAt: timestamp("checked_in_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => ({
    oneCheckInPerStudent: uniqueIndex("event_check_ins_event_student_uniq")
      .on(t.eventId, t.studentId)
      .where(sql`"deleted_at" is null`),
    idxEvent: index("event_check_ins_event_idx").on(t.eventId),
  }),
);

export const eventCheckInsRelations = relations(eventCheckIns, ({ one }) => ({
  event: one(events, {
    fields: [eventCheckIns.eventId],
    references: [events.id],
  }),
  student: one(students, {
    fields: [eventCheckIns.studentId],
    references: [students.id],
  }),
}));

export type EventCheckIn = typeof eventCheckIns.$inferSelect;
export type NewEventCheckIn = typeof eventCheckIns.$inferInsert;
