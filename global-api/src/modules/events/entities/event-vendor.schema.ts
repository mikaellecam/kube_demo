import {
  boolean,
  check,
  decimal,
  index,
  pgEnum,
  pgTable,
  text,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { baseColumns } from "@common/database/base-columns";
import { eventProjects } from "./event-project.schema";
import { eventProjectDocuments } from "./event-project-document.schema";

/**
 * The BDE's vendor directory (GENERAL-171): DJs, security firms, caterers,
 * rental companies, coach operators. Shared by every project and edited by
 * every BDE member, so next year's team finds who worked last time and how it
 * went. Unique by name among live rows, case-insensitively.
 */
export const eventVendors = pgTable(
  "event_vendors",
  {
    ...baseColumns,
    name: text("name").notNull(),
    /** Free text with suggestions: DJ, Sécurité, Traiteur, Location, Transport... */
    category: text("category"),
    contactName: text("contact_name"),
    email: text("email"),
    phone: text("phone"),
    website: text("website"),
    /** What the BDE learnt working with them. */
    notes: text("notes"),
    /**
     * What should not reach every BDE member: negotiated rates, an incident, a
     * dispute (GENERAL-178). The bureau only reads and writes it; the service
     * strips it from every other response and the audit trail redacts it.
     */
    restrictedNotes: text("restricted_notes"),
    createdBy: text("created_by").notNull(),
  },
  (t) => ({
    uniqName: uniqueIndex("event_vendors_name_uniq")
      .on(sql`lower(${t.name})`)
      .where(sql`"deleted_at" IS NULL`),
  }),
);

export const eventVendorDealStatusEnum = pgEnum("event_vendor_deal_status", [
  "QUOTE_REQUESTED",
  "QUOTE_RECEIVED",
  "SIGNED",
  "PAID",
  "CANCELLED",
]);

/**
 * A vendor engaged on one project: where the deal stands, what it costs and
 * the contract (a project document). Amounts are INFORMATIONAL: nothing here
 * writes to the treasury ledger, which stays the treasurer's. Positive
 * DECIMAL(10,2), like every amount in the API.
 *
 * `restricted` narrows a deal to the bureau and the project's responsables
 * (contract amounts), enforced in the service on every path and in the feed.
 */
export const eventProjectVendorDeals = pgTable(
  "event_project_vendor_deals",
  {
    ...baseColumns,
    projectId: uuid("project_id")
      .notNull()
      .references(() => eventProjects.id, { onDelete: "cascade" }),
    vendorId: uuid("vendor_id")
      .notNull()
      .references(() => eventVendors.id, { onDelete: "restrict" }),
    /** What they provide on this event: "DJ de 22h à 4h", "4 agents". */
    service: text("service"),
    status: eventVendorDealStatusEnum("status").notNull().default("QUOTE_REQUESTED"),
    amount: decimal("amount", { precision: 10, scale: 2 }),
    deposit: decimal("deposit", { precision: 10, scale: 2 }),
    /** The quote or signed contract, filed in the project's documents. */
    documentId: uuid("document_id").references(() => eventProjectDocuments.id, {
      onDelete: "set null",
    }),
    notes: text("notes"),
    restricted: boolean("restricted").notNull().default(false),
    createdBy: text("created_by").notNull(),
  },
  (t) => ({
    idxProject: index("event_project_vendor_deals_project_idx").on(t.projectId, t.deletedAt),
    idxVendor: index("event_project_vendor_deals_vendor_idx").on(t.vendorId),
    amountsPositive: check(
      "event_project_vendor_deals_amounts_check",
      sql`("amount" IS NULL OR "amount" >= 0) AND ("deposit" IS NULL OR "deposit" >= 0)`,
    ),
  }),
);

export type EventVendor = typeof eventVendors.$inferSelect;
export type EventProjectVendorDeal = typeof eventProjectVendorDeals.$inferSelect;
export type EventVendorDealStatus = (typeof eventVendorDealStatusEnum.enumValues)[number];
