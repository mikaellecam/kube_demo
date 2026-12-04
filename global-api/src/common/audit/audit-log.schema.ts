import { pgTable, uuid, text, timestamp, jsonb, pgEnum } from "drizzle-orm/pg-core";

export const auditActionEnum = pgEnum("audit_action", ["CREATE", "UPDATE", "DELETE", "READ"]);

export const auditLogs = pgTable("audit_logs", {
  id: uuid("id").defaultRandom().primaryKey(),
  userId: text("user_id").notNull(),
  entityType: text("entity_type").notNull(),
  entityId: uuid("entity_id").notNull(),
  action: auditActionEnum("action").notNull(),
  changes: jsonb("changes"), // { field: { old: value, new: value } }
  // When the write was performed by a BDI impersonating another user, `userId`
  // is the impersonated (effective) user and this is the real BDI who acted.
  // Null for normal, non-impersonated writes. Accountability lives here.
  impersonatedBy: text("impersonated_by"),
  timestamp: timestamp("timestamp", { withTimezone: true }).defaultNow().notNull(),
});
