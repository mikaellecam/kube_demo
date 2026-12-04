import {
  check,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { baseColumns } from "@common/database/base-columns";
import { students } from "@modules/students/entities/student.schema";
import { eventProjects } from "./event-project.schema";

/**
 * A staff shift on an event project (GENERAL-170): a role (bar, entrée, HVSS,
 * vestiaire, secours, or anything else), a time slot, how many people it needs
 * and who is on it. The role is free text with suggestions; the HVSS poster
 * reads the shifts whose role is "HVSS", case-insensitively.
 */
export const eventProjectShifts = pgTable(
  "event_project_shifts",
  {
    ...baseColumns,
    projectId: uuid("project_id")
      .notNull()
      .references(() => eventProjects.id, { onDelete: "cascade" }),
    role: text("role").notNull(),
    startsAt: timestamp("starts_at", { withTimezone: true }).notNull(),
    endsAt: timestamp("ends_at", { withTimezone: true }).notNull(),
    /** How many people the slot needs; coverage is assigned against it. */
    needed: integer("needed").notNull().default(1),
    location: text("location"),
    notes: text("notes"),
    createdBy: text("created_by").notNull(),
  },
  (t) => ({
    range: check("event_project_shifts_range_check", sql`"ends_at" > "starts_at"`),
    neededPositive: check("event_project_shifts_needed_check", sql`"needed" >= 1`),
    idxProject: index("event_project_shifts_project_idx").on(t.projectId, t.startsAt),
  }),
);

/** Who is on a shift, keyed on the person like task assignees. */
export const eventProjectShiftAssignees = pgTable(
  "event_project_shift_assignees",
  {
    ...baseColumns,
    shiftId: uuid("shift_id")
      .notNull()
      .references(() => eventProjectShifts.id, { onDelete: "cascade" }),
    studentId: uuid("student_id")
      .notNull()
      .references(() => students.id, { onDelete: "restrict" }),
  },
  (t) => ({
    oneLivePerPerson: uniqueIndex("event_project_shift_assignees_live_uniq")
      .on(t.shiftId, t.studentId)
      .where(sql`"deleted_at" is null`),
    idxStudent: index("event_project_shift_assignees_student_idx").on(t.studentId),
  }),
);

export type EventProjectShift = typeof eventProjectShifts.$inferSelect;
