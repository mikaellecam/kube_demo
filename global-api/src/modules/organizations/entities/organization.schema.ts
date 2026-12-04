import { pgTable, text, jsonb, pgEnum, uniqueIndex } from "drizzle-orm/pg-core";
import { relations, sql } from "drizzle-orm";
import { baseColumns } from "@common/database/base-columns";
import { spendingEntities } from "./spending-entity.schema";

/**
 * V0 spec §7.1
 * - UMBRELLA: the BDE itself (single row, cannot be archived)
 * - CLUB: student-led group, finances flow through BDE
 * - ASSOCIATION: legally independent (BDA, etc.) with own bank account
 */
export const organizationTypeEnum = pgEnum("organization_type", [
  "UMBRELLA",
  "CLUB",
  "ASSOCIATION",
]);

export const organizationStatusEnum = pgEnum("organization_status", ["ACTIVE", "ARCHIVED"]);

/**
 * Optional structured legal information. For ASSOCIATIONs it carries the
 * legal status; for the UMBRELLA row it doubles as the BDE info block used as
 * the header on every generated PDF (ODR, mandate report, account statements).
 */
export interface OrganizationLegalInfo {
  address?: string;
  postalCode?: string;
  city?: string;
  siren?: string;
  siret?: string;
  rna?: string;
  formeJuridique?: string;
  contactPhone?: string;
  contactEmail?: string;
}

export const organizations = pgTable(
  "organizations",
  {
    ...baseColumns,
    name: text("name").notNull(),
    slug: text("slug").notNull(),
    type: organizationTypeEnum("type").notNull(),
    status: organizationStatusEnum("status").notNull().default("ACTIVE"),
    contactEmail: text("contact_email"),
    legalInfo: jsonb("legal_info").$type<OrganizationLegalInfo>(),
  },
  (table) => ({
    uniqNameActive: uniqueIndex("organizations_name_active_uniq")
      .on(table.name)
      .where(sql`"deleted_at" IS NULL`),
    uniqSlugActive: uniqueIndex("organizations_slug_active_uniq")
      .on(table.slug)
      .where(sql`"deleted_at" IS NULL`),
  }),
);

export const organizationsRelations = relations(organizations, ({ many }) => ({
  spendingEntities: many(spendingEntities),
}));

export type Organization = typeof organizations.$inferSelect;
export type NewOrganization = typeof organizations.$inferInsert;
