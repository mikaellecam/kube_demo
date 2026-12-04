import { pgTable, text, boolean } from "drizzle-orm/pg-core";
import { baseColumns } from "@common/database/base-columns";

/**
 * Singleton content for the mobile "Renouvelle ta cotisation" page — BDE-authored,
 * exactly one row. Free-text markdown instructions (e.g. "va voir X en salle Z, à
 * telle heure") plus an OPTIONAL online-payment CTA (a HelloAsso / Stripe link)
 * gated by `onlinePaymentEnabled` so the BDE flips it on the day they have a link.
 * Cotisations are cash/in-person only today ⇒ the toggle defaults OFF.
 */
export const cotisationRenewal = pgTable("cotisation_renewal", {
  ...baseColumns,
  title: text("title").notNull().default(""),
  body: text("body").notNull().default(""),
  onlinePaymentEnabled: boolean("online_payment_enabled").notNull().default(false),
  onlinePaymentUrl: text("online_payment_url"),
  onlinePaymentLabel: text("online_payment_label"),
  updatedBy: text("updated_by"),
});

export type CotisationRenewal = typeof cotisationRenewal.$inferSelect;
export type NewCotisationRenewal = typeof cotisationRenewal.$inferInsert;
