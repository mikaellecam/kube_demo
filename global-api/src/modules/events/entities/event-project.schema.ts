import {
  index,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";
import { relations, sql } from "drizzle-orm";
import { baseColumns } from "@common/database/base-columns";
import { students } from "@modules/students/entities/student.schema";

/**
 * The project types the BDE edits from the dashboard (Événements > Projets >
 * Gérer les types), any BDE member. Unique among live rows, case-insensitively.
 * Deleting is soft and a project keeps pointing at its type, so it still shows
 * the name it was filed under.
 */
export const eventProjectTypes = pgTable(
  "event_project_types",
  {
    ...baseColumns,
    name: text("name").notNull(),
    /** Ticked on a new project of this type; the BDE adjusts them per project. */
    defaultCharacteristicIds: uuid("default_characteristic_ids")
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
  },
  (t) => ({
    uniqName: uniqueIndex("event_project_types_name_uniq")
      .on(sql`lower(${t.name})`)
      .where(sql`"deleted_at" IS NULL`),
  }),
);

/**
 * What an event involves, as far as rules go (GENERAL-168): alcohol, amplified
 * music, an overnight stay... A list every BDE member edits, like the project
 * types. A project ticks some (`event_projects.characteristic_ids`), and a
 * checklist item applies when every characteristic it requires is ticked.
 * Soft delete: a project that ticked a deleted one keeps it ticked.
 */
export const eventCharacteristics = pgTable(
  "event_characteristics",
  {
    ...baseColumns,
    name: text("name").notNull(),
  },
  (t) => ({
    uniqName: uniqueIndex("event_characteristics_name_uniq")
      .on(sql`lower(${t.name})`)
      .where(sql`"deleted_at" IS NULL`),
  }),
);

/** No IDEA: a project only exists in the dashboard once it is being prepared. */
export const eventProjectStatusEnum = pgEnum("event_project_status", [
  "PREPARATION",
  "READY",
  "DONE",
  "CLOSED",
]);

/**
 * The BDE's internal project for organising an event (GENERAL-161). Deliberately
 * NOT the event students see: that stays the `events` row, linked here through
 * the nullable `events.project_id`, zero, one or several per project. Nothing is
 * copied from a project to its app events after creation, so staff times and the
 * internal title never reach the app on their own.
 *
 * BDE only: every BDE staff account may read and write every project. There are
 * no per-project roles; `event_project_responsables` is information, not access.
 */
export const eventProjects = pgTable(
  "event_projects",
  {
    ...baseColumns,
    title: text("title").notNull(),
    /** Internal notes; the first copy of an app event's description, nothing more. */
    description: text("description"),
    location: text("location"),
    /**
     * Internal span, setup to teardown. The anchor for relative (J-x) dates.
     * Null while the date is unknown: a project starts as a name,
     * and J-x tasks have no calendar date until it is set.
     */
    startsAt: timestamp("starts_at", { withTimezone: true }),
    endsAt: timestamp("ends_at", { withTimezone: true }),
    /** Null until chosen; picking one then pre-ticks its characteristics. */
    typeId: uuid("type_id").references(() => eventProjectTypes.id, { onDelete: "restrict" }),
    status: eventProjectStatusEnum("status").notNull().default("PREPARATION"),
    /**
     * The characteristics ticked on this project (GENERAL-168). An array, not a
     * join table: the one question asked of it is "does it contain every id an
     * item requires", which Postgres answers with `<@`.
     */
    characteristicIds: uuid("characteristic_ids")
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    /** The edition this one was copied from (GENERAL-173); its bilan is shown here. */
    copiedFromId: uuid("copied_from_id").references((): AnyPgColumn => eventProjects.id, {
      onDelete: "set null",
    }),
    /** The bilan's free-text debrief (GENERAL-174): what worked, what to change next time. */
    debriefWorked: text("debrief_worked"),
    debriefImprove: text("debrief_improve"),
    createdBy: text("created_by").notNull(),
  },
  (t) => ({
    idxStartsAt: index("event_projects_starts_at_idx").on(t.startsAt),
  }),
);

/**
 * Who is responsible for a project. Keyed on the person (`students`), like pôle
 * membership, so a member's several logins resolve to one responsable. Removing
 * one soft-deletes the row; the partial unique lets them be added back.
 */
export const eventProjectResponsables = pgTable(
  "event_project_responsables",
  {
    ...baseColumns,
    projectId: uuid("project_id")
      .notNull()
      .references(() => eventProjects.id, { onDelete: "cascade" }),
    studentId: uuid("student_id")
      .notNull()
      .references(() => students.id, { onDelete: "restrict" }),
  },
  (t) => ({
    oneLivePerPerson: uniqueIndex("event_project_responsables_live_uniq")
      .on(t.projectId, t.studentId)
      .where(sql`"deleted_at" is null`),
    idxStudent: index("event_project_responsables_student_idx").on(t.studentId),
  }),
);

export const eventProjectResponsablesRelations = relations(eventProjectResponsables, ({ one }) => ({
  project: one(eventProjects, {
    fields: [eventProjectResponsables.projectId],
    references: [eventProjects.id],
  }),
  student: one(students, {
    fields: [eventProjectResponsables.studentId],
    references: [students.id],
  }),
}));

export type EventProject = typeof eventProjects.$inferSelect;
export type EventProjectType = typeof eventProjectTypes.$inferSelect;
export type EventProjectStatus = (typeof eventProjectStatusEnum.enumValues)[number];
