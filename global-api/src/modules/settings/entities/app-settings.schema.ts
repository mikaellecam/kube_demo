import { pgTable, text, boolean, doublePrecision, decimal, integer } from "drizzle-orm/pg-core";
import { baseColumns } from "@common/database/base-columns";

/**
 * App-wide, BDE-editable settings — a singleton (exactly one row). Holds the
 * small pieces of global config the BDE wants to change without an app release.
 *
 * Holds the public BDE website URL (opened from the mobile "Paramètres" screen)
 * and the campus-map viewport. Grows by adding columns here.
 *
 * MAP VIEWPORT — the `map_*` columns are all-or-nothing: clients treat the
 * viewport as configured only when every column is non-null, and otherwise fall
 * back to their built-in constants (mobile `features/carte/map-style.ts`,
 * dashboard `components/shared/map/campus.ts`). Those constants must NOT be
 * deleted: the mobile app has no query persistence, so a cold offline start has
 * no settings to read.
 *
 * Stored flat (not jsonb) so each value is independently validatable and
 * queryable; the API exposes them as one nested `map` object.
 */
export const appSettings = pgTable("app_settings", {
  ...baseColumns,
  bdeWebsiteUrl: text("bde_website_url"),

  /**
   * Cotisation prices, in euros. A singleton is honest here because the price
   * has never varied by mandate, and history is protected anyway: the amount is
   * snapshotted onto each `cotisants` row at creation, so changing these cannot
   * restate a past cotisation or the ledger line computed from it.
   */
  cotisationPriceFull: decimal("cotisation_price_full", { precision: 10, scale: 2 }),
  cotisationPriceDemi: decimal("cotisation_price_demi", { precision: 10, scale: 2 }),
  /**
   * NDF submission kill-switch. When true, `ExpenseReportsService.create()`
   * refuses every new note de frais and the dashboard replaces the submission
   * form with `ndfBlockedMessage` (plus `ndfBlockedUrl` as a link, when set).
   *
   * The flag is the toggle and the message is kept independently of it, so
   * turning submission back on does not lose the notice the treasurer wrote.
   * Validation only: approving, rejecting and reimbursing already-submitted
   * NDFs is untouched.
   */
  ndfSubmissionsBlocked: boolean("ndf_submissions_blocked").notNull().default(false),
  ndfBlockedMessage: text("ndf_blocked_message"),
  ndfBlockedUrl: text("ndf_blocked_url"),

  /**
   * Forced-update gate for the mobile app. When set, an install whose
   * `Updates.runtimeVersion` is lower than this is held behind a blocking
   * "install the update" screen. NULL (the default) means no gate.
   *
   * This is the RUNTIME version, not the `expo.version` the app displays.
   * `mobile/scripts/bump-version.mjs` moves the displayed one on every OTA
   * publish, so a phone still running an old native binary reports whatever the
   * latest JS bundle says — useless as a gate. `runtimeVersion` moves only when
   * the native surface changes, which is precisely when a store update is the
   * only way forward and an OTA cannot help.
   *
   * Format is enforced as `x.y.z` by AppSettingsService: the client comparison
   * fails OPEN on anything it cannot parse, so a typo here would silently
   * disable the gate rather than announce itself.
   */
  minRuntimeVersion: text("min_runtime_version"),

  /**
   * The same gate, one level down: the lowest `expo.version` (the JS BUNDLE's
   * version, which `bump-version.mjs` moves on every OTA publish) allowed in.
   * Use this to make an OTA mandatory.
   *
   * Separate from `minRuntimeVersion` because the two have different remedies.
   * A stale bundle the app can fix itself, in seconds, without the stores
   * (`fetchUpdateAsync` + `reloadAsync`), which is the whole point: an OTA
   * otherwise lands on the SECOND cold start, and on Android a cold start means
   * killing the process, so an important fix can sit unapplied for days. A stale
   * native binary can only be fixed from the store.
   */
  minAppVersion: text("min_app_version"),

  /**
   * The three charter clocks, in days. NULL means that clock does not run, and
   * NULL is the default: the BDE decides whether a charter expires at all.
   *
   * - `charterValidityDays`: how long a validated charter lasts. NULL, and a
   *   signature holds until a passation or a new template demands another.
   * - `charterGraceDays`: days between the deadline and writes stopping. NULL,
   *   and writes never stop: the whole write block is unreachable, by choice.
   * - `charterOnboardingDays`: the runway an org that has NEVER signed gets.
   *   NULL, and it is asked for its charter without ever being on a clock.
   *
   * Read by `loadCharterFacts` and applied in `computeCharterStatus`; nothing
   * here is copied onto a charter row, so changing a value re-decides every
   * organization on the next read. The one exception is `ac_charters.valid_until`,
   * stamped at validation from the validity in force that day.
   */
  charterValidityDays: integer("charter_validity_days"),
  charterGraceDays: integer("charter_grace_days"),
  charterOnboardingDays: integer("charter_onboarding_days"),

  /** Initial camera target, [lng, lat]. */
  mapCenterLng: doublePrecision("map_center_lng"),
  mapCenterLat: doublePrecision("map_center_lat"),
  /** Initial zoom, and the floor/ceiling the camera is clamped to. */
  mapZoom: doublePrecision("map_zoom"),
  mapMinZoom: doublePrecision("map_min_zoom"),
  mapMaxZoom: doublePrecision("map_max_zoom"),
  /**
   * Pan clamp, [west, south, east, north]. MUST stay inside the basemap
   * pmtiles extent or users pan into blank grey tiles — enforced server-side in
   * AppSettingsService against the live archive header.
   */
  mapBoundsWest: doublePrecision("map_bounds_west"),
  mapBoundsSouth: doublePrecision("map_bounds_south"),
  mapBoundsEast: doublePrecision("map_bounds_east"),
  mapBoundsNorth: doublePrecision("map_bounds_north"),

  updatedBy: text("updated_by"),
});

export type AppSettings = typeof appSettings.$inferSelect;
export type NewAppSettings = typeof appSettings.$inferInsert;
