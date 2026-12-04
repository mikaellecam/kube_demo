import { pgTable, text, timestamp, pgEnum, uniqueIndex } from "drizzle-orm/pg-core";
import { baseColumns } from "@common/database/base-columns";

/**
 * Distinguishes the two French engineering school programmes.
 * - FISE: Formation Initiale Sous Statut Étudiant (classic student status)
 * - FISA: Formation Initiale Sous Statut Apprenti (apprenticeship)
 *
 * A given filière can exist as one or both — e.g. "Informatique & Cybersécurité"
 * (ICy) has FISE and FISA variants, so two rows; some filières exist in only
 * one of the two.
 */
export const filiereProgramTypeEnum = pgEnum("filiere_program_type", ["FISE", "FISA"]);

/**
 * School filières (majors). Managed by BDI under the "École" admin section.
 * Replaces the previous free-text `filiere` column on cotisants/org_members.
 *
 * Renames cascade automatically because cotisants/org_members reference
 * filieres.id by FK.
 */
export const filieres = pgTable(
  "filieres",
  {
    ...baseColumns,
    name: text("name").notNull(),
    code: text("code"),
    programType: filiereProgramTypeEnum("program_type").notNull(),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
  },
  (table) => ({
    uniqueNameProgram: uniqueIndex("filieres_name_program_uniq").on(table.name, table.programType),
  }),
);

export type Filiere = typeof filieres.$inferSelect;
export type NewFiliere = typeof filieres.$inferInsert;
