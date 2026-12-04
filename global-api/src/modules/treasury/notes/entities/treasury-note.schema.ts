import { doublePrecision, index, pgTable, text, uuid } from "drizzle-orm/pg-core";
import { baseColumns } from "@common/database/base-columns";

/**
 * A column of the treasurers' notes board (GENERAL-205). The treasurers name
 * and order the columns themselves: a column is a heading, not a state.
 */
export const treasuryNoteColumns = pgTable("treasury_note_columns", {
  ...baseColumns,
  title: text("title").notNull(),
  /** A float, so a move between two columns writes one row. */
  position: doublePrecision("position").notNull().default(0),
});

/**
 * A note on the board: a title and free text. Never a password: those live in
 * the vault's Trésorerie collection, and `vaultUrl` links to the item there.
 */
export const treasuryNotes = pgTable(
  "treasury_notes",
  {
    ...baseColumns,
    columnId: uuid("column_id")
      .notNull()
      .references(() => treasuryNoteColumns.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    body: text("body").notNull().default(""),
    vaultUrl: text("vault_url"),
    /** Order inside a column, same scheme as `event_project_tasks.position`. */
    position: doublePrecision("position").notNull().default(0),
  },
  (t) => ({
    idxColumn: index("treasury_notes_column_idx").on(t.columnId, t.position),
  }),
);

export type TreasuryNoteColumn = typeof treasuryNoteColumns.$inferSelect;
export type TreasuryNote = typeof treasuryNotes.$inferSelect;
