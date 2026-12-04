// Owned by the Auth module. better-auth dictates table + column names
// (camelCase, singular). Does NOT use @common/database/base-columns because
// better-auth manages its own id/createdAt/updatedAt lifecycle and does not
// support soft deletion. Do not add `deletedAt` here.
import { pgTable, text, boolean, timestamp } from "drizzle-orm/pg-core";

export const user = pgTable("user", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: boolean("emailVerified").notNull().default(false),
  image: text("image"),
  createdAt: timestamp("createdAt", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updatedAt", { withTimezone: true }).notNull().defaultNow(),
  // Application-owned additional fields (see better-auth additionalFields config).
  // groups: raw Authentik group names. Resolved to an AuthGroup at request time
  // by the SessionGuard (resolveAuthGroup); never trusted across sign-ins.
  groups: text("groups").array().notNull().default([]),
  // orgId: Authentik `org_id` attribute mirrored from the OIDC profile.
  // Populated only for `a&c-account` service accounts.
  orgId: text("orgId"),
  // disabledAt: local kill switch, independent of Authentik. Set, the account is
  // refused by the SessionGuard on the very next request and cannot sign back
  // in. Exists because group membership is only read at sign-in: removing
  // someone from a group in Authentik does nothing to a session already issued,
  // and better-auth slides `expiresAt` forward on activity, so an active session
  // never expires on its own. Read LIVE from this row by the guard, never from
  // the better-auth session payload, so the production cookie cache cannot serve
  // a stale "still enabled" for up to 5 minutes after an offboarding.
  disabledAt: timestamp("disabledAt", { withTimezone: true }),
  // isRoleAccount: this login is a POSITION, not a person — `bdi@` (handed to
  // the next BDI each mandate) and the `a&c-account` service accounts (shared
  // across a bureau, see expense-reports.service.ts on why they get no
  // reimbursement profile). Such a login may authenticate and hold grants, but
  // may never join a `students` row: linking one would hand the next holder the
  // previous person's card, cotisation and profile.
  //
  // Like `disabledAt`, this is app-owned and deliberately NOT registered in
  // better-auth `additionalFields` — the drizzle adapter field-filters OAuth
  // writes against better-auth's known schema, so no OIDC claim can set it.
  // Only a BDI can, from the dashboard.
  isRoleAccount: boolean("is_role_account").notNull().default(false),
  // fullAccess: "Accès complet (bureau)". App-side BDI-equivalent authority for
  // the BDE président / VP / secrétaire, toggled per login from /permissions.
  // It exists so they do not have to join the Authentik `bdi` group, which is
  // is_superuser there and would hand them the identity provider itself.
  //
  // Excludes the platform-admin core, which stays reserved to real `bdi`
  // membership: permission grants, impersonation, account disable/enable and
  // the GDPR deletion queue. See @BdiOnly() and hasFullAccess() in ../types.
  //
  // Honoured ONLY for a login resolving to BDE_STAFF. A row hand-set on an
  // a&c-account or a student is inert, which is what stops a shared club
  // credential from ever reaching the BDI branch of the org-scoping helpers.
  //
  // App-owned and, like `disabledAt` and `isRoleAccount` above, deliberately
  // NOT a better-auth additionalField: the drizzle adapter field-filters OAuth
  // writes, so no OIDC claim can set it. Read LIVE from this row by the guard,
  // never from the better-auth session payload, so revoking it takes effect on
  // the next request instead of after the 5-minute cookie cache.
  fullAccess: boolean("full_access").notNull().default(false),
});

export type User = typeof user.$inferSelect;
