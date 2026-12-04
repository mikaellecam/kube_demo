import { pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { user } from "@common/auth/entities/user.schema";

/**
 * Saved reimbursement details so a contributor doesn't re-key name / address /
 * IBAN on every NDF. Keyed by the better-auth user id (covers staff, BDI and
 * A&C accounts — not only students). The IBAN is encrypted at rest via
 * CryptoService; name/address are plaintext but kept out of list/audit payloads.
 */
export const reimbursementProfiles = pgTable("reimbursement_profiles", {
  userId: text("user_id")
    .primaryKey()
    .references(() => user.id, { onDelete: "cascade" }),
  claimantFirstName: text("claimant_first_name").notNull(),
  claimantLastName: text("claimant_last_name").notNull(),
  address: text("address").notNull(),
  postalCode: text("postal_code").notNull(),
  city: text("city").notNull(),
  /** AES-256-GCM ciphertext (enc:v1:...). */
  ibanEncrypted: text("iban_encrypted").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});

export type ReimbursementProfile = typeof reimbursementProfiles.$inferSelect;
export type NewReimbursementProfile = typeof reimbursementProfiles.$inferInsert;
