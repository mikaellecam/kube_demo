// Owned by the Auth module. Column names dictated by better-auth (camelCase).
import { pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { organizations } from "@modules/organizations/entities/organization.schema";
import { user } from "./user.schema";

export const session = pgTable("session", {
  id: text("id").primaryKey(),
  token: text("token").notNull().unique(),
  userId: text("userId")
    .notNull()
    .references(() => user.id, { onDelete: "cascade" }),
  expiresAt: timestamp("expiresAt", { withTimezone: true }).notNull(),
  createdAt: timestamp("createdAt", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updatedAt", { withTimezone: true }).notNull().defaultNow(),
  ipAddress: text("ipAddress"),
  userAgent: text("userAgent"),
  // App-owned, NOT a better-auth field. When a BDI is impersonating, this holds
  // the impersonated user's id. better-auth ignores the column (it only manages
  // the columns in its adapter schema); we read/write it directly via Drizzle.
  // Read live from this row in the SessionGuard (bypasses the cookie cache) so
  // start/stop takes effect immediately. Set/cleared by the impersonation
  // controller. See common/auth/impersonation.controller.ts.
  impersonatedUserId: text("impersonatedUserId").references(() => user.id, {
    onDelete: "set null",
  }),
  // App-owned, like `impersonatedUserId`. The A&C this dashboard session is
  // acting for, picked by a person holding an `ac_access` row for it. SessionGuard
  // re-validates it against that row on every request and ignores it when stale,
  // so revoking access needs no session cleanup. Lives on the session, not the
  // user, so the same person's mobile session is never resolved as an A&C.
  // Written only by ActingOrgController.
  actingOrgId: uuid("actingOrgId").references(() => organizations.id, {
    onDelete: "set null",
  }),
});

export type Session = typeof session.$inferSelect;
