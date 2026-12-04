import { pgTable, text, uuid, uniqueIndex } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { baseColumns } from "@common/database/base-columns";
import { bdePoles } from "./bde-pole.schema";
import { bdeRoles } from "./bde-role.schema";
import { students } from "@modules/students/entities/student.schema";

export const bdePoleMembers = pgTable(
  "bde_pole_members",
  {
    ...baseColumns,
    poleId: uuid("pole_id")
      .notNull()
      .references(() => bdePoles.id),
    studentId: uuid("student_id")
      .notNull()
      .references(() => students.id),
    roleId: uuid("role_id").references(() => bdeRoles.id),
    mandateYear: text("mandate_year").notNull(),
  },
  (table) => [
    uniqueIndex("bde_pole_members_student_mandate_uniq")
      .on(table.studentId, table.mandateYear)
      .where(sql`${table.deletedAt} IS NULL`),
  ],
);

export type BdePoleMember = typeof bdePoleMembers.$inferSelect;
export type NewBdePoleMember = typeof bdePoleMembers.$inferInsert;
