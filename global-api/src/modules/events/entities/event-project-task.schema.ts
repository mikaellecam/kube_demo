import {
  boolean,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { baseColumns } from "@common/database/base-columns";
import { students } from "@modules/students/entities/student.schema";
import { eventProjects } from "./event-project.schema";
import { eventChecklistItems } from "./event-checklist.schema";
import { eventProjectDocuments } from "./event-project-document.schema";
import { eventProjectVendorDeals } from "./event-vendor.schema";

/** The board's columns. Fixed on purpose: the cross-project "Mes tâches" view groups by them. */
export const eventTaskStatusEnum = pgEnum("event_task_status", [
  "TODO",
  "IN_PROGRESS",
  "BLOCKED",
  "DONE",
]);

export const eventTaskPriorityEnum = pgEnum("event_task_priority", [
  "NONE",
  "LOW",
  "MEDIUM",
  "HIGH",
  "URGENT",
]);

export interface EventTaskChecklistItem {
  id: string;
  text: string;
  done: boolean;
}

/**
 * A task on an event project's board (GENERAL-162). Any BDE member edits any
 * task, like everything else in a project.
 *
 * `dueOffsetDays` is RELATIVE to the project's start day (J-30 is -30), not a
 * date: moving the event moves its deadlines, and a copy for next year's
 * edition keeps them. The dashboard turns it into a date in local time.
 */
export const eventProjectTasks = pgTable(
  "event_project_tasks",
  {
    ...baseColumns,
    projectId: uuid("project_id")
      .notNull()
      .references(() => eventProjects.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    description: text("description"),
    status: eventTaskStatusEnum("status").notNull().default("TODO"),
    priority: eventTaskPriorityEnum("priority").notNull().default("NONE"),
    dueOffsetDays: integer("due_offset_days"),
    isMilestone: boolean("is_milestone").notNull().default(false),
    labels: text("labels")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    checklist: jsonb("checklist").$type<EventTaskChecklistItem[]>().notNull().default([]),
    /** Order inside a column. A float, so a drop between two cards writes one row. */
    position: doublePrecision("position").notNull().default(0),
    /** Set when the regulatory checklist created this task (GENERAL-168). */
    checklistItemId: uuid("checklist_item_id").references(() => eventChecklistItems.id, {
      onDelete: "set null",
    }),
    /** The supporting document linked to the task, required when its item says so. */
    documentId: uuid("document_id").references(() => eventProjectDocuments.id, {
      onDelete: "set null",
    }),
    /**
     * Set when the task is a deadline of a vendor deal (GENERAL-177). Never a
     * restricted deal's: task titles reach every BDE member.
     */
    vendorDealId: uuid("vendor_deal_id").references(() => eventProjectVendorDeals.id, {
      onDelete: "set null",
    }),
    createdBy: text("created_by").notNull(),
  },
  (t) => ({
    idxBoard: index("event_project_tasks_board_idx").on(t.projectId, t.status, t.position),
    idxVendorDeal: index("event_project_tasks_vendor_deal_idx").on(t.vendorDealId),
    // One task per checklist item per project, deleted ones included: a removed
    // regulatory task comes back through the corbeille, not as a duplicate.
    // NULLs are distinct, so ordinary tasks are untouched.
    oneTaskPerItem: uniqueIndex("event_project_tasks_checklist_item_uniq").on(
      t.projectId,
      t.checklistItemId,
    ),
  }),
);

/** Who a task is assigned to, keyed on the person like project responsables. */
export const eventProjectTaskAssignees = pgTable(
  "event_project_task_assignees",
  {
    ...baseColumns,
    taskId: uuid("task_id")
      .notNull()
      .references(() => eventProjectTasks.id, { onDelete: "cascade" }),
    studentId: uuid("student_id")
      .notNull()
      .references(() => students.id, { onDelete: "restrict" }),
  },
  (t) => ({
    oneLivePerPerson: uniqueIndex("event_project_task_assignees_live_uniq")
      .on(t.taskId, t.studentId)
      .where(sql`"deleted_at" is null`),
    idxStudent: index("event_project_task_assignees_student_idx").on(t.studentId),
  }),
);

export type EventProjectTask = typeof eventProjectTasks.$inferSelect;
export type EventTaskStatus = (typeof eventTaskStatusEnum.enumValues)[number];
export type EventTaskPriority = (typeof eventTaskPriorityEnum.enumValues)[number];
