import { check, index, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { baseColumns } from "@common/database/base-columns";
import { students } from "@modules/students/entities/student.schema";
import { eventProjects } from "./event-project.schema";

/**
 * One block of an event project's hourly planning (GENERAL-169): montage,
 * ouverture des portes, set du DJ, démontage. Real date-times, not offsets: the
 * planning is the day itself, written once the date is known. Equipment is not
 * stored here: it comes from the inventory reservations of the project's app
 * events, read through the inventory's own access rule.
 */
export const eventProjectBlocks = pgTable(
  "event_project_blocks",
  {
    ...baseColumns,
    projectId: uuid("project_id")
      .notNull()
      .references(() => eventProjects.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    startsAt: timestamp("starts_at", { withTimezone: true }).notNull(),
    endsAt: timestamp("ends_at", { withTimezone: true }).notNull(),
    location: text("location"),
    /** Who runs this block: a BDE member, keyed on the person. */
    leadStudentId: uuid("lead_student_id").references(() => students.id, { onDelete: "set null" }),
    notes: text("notes"),
    createdBy: text("created_by").notNull(),
  },
  (t) => ({
    range: check("event_project_blocks_range_check", sql`"ends_at" > "starts_at"`),
    idxProject: index("event_project_blocks_project_idx").on(t.projectId, t.startsAt),
  }),
);

export type EventProjectBlock = typeof eventProjectBlocks.$inferSelect;
