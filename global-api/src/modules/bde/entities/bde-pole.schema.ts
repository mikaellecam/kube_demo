import { pgTable, text, boolean, uniqueIndex } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { baseColumns } from "@common/database/base-columns";

export const bdePoles = pgTable(
  "bde_poles",
  {
    ...baseColumns,
    name: text("name").notNull(),
    slug: text("slug").notNull(),
    isBureau: boolean("is_bureau").notNull().default(false),
    /** Optional team photo (relative `/api/...` URL) shown on the app's
     *  "Découvre l'équipe BDE" screen. Authored under the dashboard Application
     *  umbrella; the membership itself is managed in /bde/poles. */
    photoUrl: text("photo_url"),
  },
  (table) => ({
    uniqSlugActive: uniqueIndex("bde_poles_slug_active_uniq")
      .on(table.slug)
      .where(sql`"deleted_at" IS NULL`),
  }),
);

export type BdePole = typeof bdePoles.$inferSelect;
export type NewBdePole = typeof bdePoles.$inferInsert;
