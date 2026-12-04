// Owned by the Auth module. Used internally by better-auth to store
// short-lived state (OIDC state, PKCE verifier, email verification tokens).
// Column names dictated by better-auth (camelCase).
import { pgTable, text, timestamp } from "drizzle-orm/pg-core";

export const verification = pgTable("verification", {
  id: text("id").primaryKey(),
  identifier: text("identifier").notNull(),
  value: text("value").notNull(),
  expiresAt: timestamp("expiresAt", { withTimezone: true }).notNull(),
  createdAt: timestamp("createdAt", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updatedAt", { withTimezone: true }).notNull().defaultNow(),
});

export type Verification = typeof verification.$inferSelect;
