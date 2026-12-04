import { pgTable, text, boolean, integer, index, uniqueIndex } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { baseColumns } from "@common/database/base-columns";

/**
 * One entry point in the mobile app: a tile on the services hub (the `menu` tab)
 * or a row on the Profil page. BDE-authored and immediate (the `application`
 * grant, no moderation), like `info_content_items`.
 *
 * This table controls the ENTRANCES, not the rooms. The screens themselves ship
 * in the mobile bundle; what lives here is which of them a student is offered,
 * under what label and icon, and in what order. That is the whole point: a tile
 * whose page is not presentable yet can be pulled today, without an OTA update
 * (which reaches 500 students at their own pace) or a store release.
 *
 * Consequence to remember: hiding a row hides the entrance, not the room. Every
 * file under the mobile `src/app/` tree is a deep link, so the screen stays
 * reachable by URL. This is not a security boundary.
 *
 * The mobile app can only ever be MORE restrictive than this table. Three
 * entries carry a condition the backend cannot see (staff scanner access, a
 * device-local setup latch, the cotisant split), so the client ANDs its own gate
 * onto `isVisible`. No edit here can leak the scanner tile to a student.
 */
export const appMenuItems = pgTable(
  "app_menu_items",
  {
    ...baseColumns,
    /**
     * Which surface the entry belongs to: "MENU" (the services hub) or "PROFIL".
     * Plain text rather than a pgEnum: a new screen is a mobile release anyway,
     * and a hand-written enum migration buys nothing here. Validated by @IsIn.
     */
    screen: text("screen").notNull(),
    /** Stable slug. The mobile app keys its local gates off this, so it is not renamable. */
    key: text("key").notNull(),
    /** The visible text (tile label / row label). */
    label: text("label").notNull(),
    /**
     * "fa6:tags" / "ion:card" — icon family prefix + glyph name, in one column.
     *
     * NULLNESS IS LOAD-BEARING on the MENU screen: an icon makes it an 84px
     * ServiceTile, no icon makes it a 60px LinkTile. That is deliberately not a
     * separate `variant` value, because it makes "featured tile with no icon"
     * and "text link with an icon" both unrepresentable.
     */
    icon: text("icon"),
    /**
     * Presentation. MENU: TILE | BANNER | SEARCH. PROFIL: PLAIN | GOLD | DANGER.
     * BANNER and SEARCH are the two singletons at the top of the hub (the campus
     * map banner and the search bar); they are seeded, never created.
     * Checked against `screen` in the service, not by a DB constraint.
     */
    variant: text("variant").notNull(),
    /**
     * Where it goes. Either an internal expo-router path
     * ("/(app)/(tabs)/menu/infos/chants" — a flat string resolves dynamic
     * segments, see menu/carte.tsx) or an external "https://…". NULL for SEARCH,
     * whose target is fixed in the app.
     */
    href: text("href"),
    isVisible: boolean("is_visible").notNull().default(true),
    /** Manual order within a screen (lower = first). */
    sortOrder: integer("sort_order").notNull().default(0),
    createdBy: text("created_by"),
    updatedBy: text("updated_by"),
  },
  (t) => ({
    // The hot path: one screen's visible entries, in order.
    idxScreen: index("app_menu_items_screen_idx").on(
      t.screen,
      t.isVisible,
      t.deletedAt,
      t.sortOrder,
    ),
    // PARTIAL, on purpose. A plain unique index plus soft deletion is the bug
    // that locked returning students out (migration 0054): deleting an entry
    // would then permanently burn its key.
    uniqKey: uniqueIndex("app_menu_items_key_uniq")
      .on(t.key)
      .where(sql`${t.deletedAt} IS NULL`),
  }),
);

export type AppMenuItem = typeof appMenuItems.$inferSelect;
export type NewAppMenuItem = typeof appMenuItems.$inferInsert;
