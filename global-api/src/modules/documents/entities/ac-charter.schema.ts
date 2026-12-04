import {
  boolean,
  date,
  index,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { baseColumns } from "@common/database/base-columns";
import { organizations } from "@modules/organizations/entities/organization.schema";
import { acMandates } from "@modules/organizations/entities/ac-mandate.schema";
import { acCharterTemplates } from "./ac-charter-template.schema";
import { acDocuments } from "./ac-document.schema";

/**
 * PENDING -> ACTIVE | REJECTED, and ACTIVE -> SUPERSEDED when a renewal is
 * validated. Nothing ever leaves this table.
 */
export const acCharterStatusEnum = pgEnum("ac_charter_status", [
  "PENDING",
  "ACTIVE",
  "REJECTED",
  "SUPERSEDED",
]);

/**
 * One signed charter an association uploaded, and the BDE's decision on it.
 *
 * This is a retained legal record before it is a feature: it is what says which
 * association signed which version of the charter, under which president, on
 * which day, and who at the BDE accepted it. It is kept for ten years on the
 * treasury volume and there is no delete route on it for anybody.
 *
 * The uploaded PDF is not stored here. It is filed in `ac_documents` under the
 * "charte" category like any other paperwork, and `documentId` points at it,
 * which is what "the charter lives inside the Documents module" means in
 * practice: one cabinet, one download path, one retention rule.
 */
export const acCharters = pgTable(
  "ac_charters",
  {
    ...baseColumns,
    /**
     * restrict, NOT cascade, unlike every other org-scoped table here. A BDI
     * hard-deleting an archived org must not silently erase a retained legal
     * record. `OrganizationsService.permanentDelete` carries the matching
     * count check so this surfaces as a French 400 and not a raw FK violation.
     */
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    templateId: uuid("template_id")
      .notNull()
      .references(() => acCharterTemplates.id, { onDelete: "restrict" }),
    /** The filed PDF, in the org's own document cabinet. */
    documentId: uuid("document_id")
      .notNull()
      .references(() => acDocuments.id, { onDelete: "restrict" }),
    status: acCharterStatusEnum("status").notNull().default("PENDING"),
    /**
     * The signatory, as typed at upload. Plain text on purpose: the record must
     * name who signed independently of `org_memberships`, which archives, and of
     * `students`, which GDPR-anonymises. See the note on `acMandates.presidentName`.
     */
    signedPresidentName: text("signed_president_name").notNull(),
    /** The date written next to the signature on the paper. */
    signedOn: date("signed_on"),
    mandateId: uuid("mandate_id").references(() => acMandates.id, { onDelete: "set null" }),
    uploadedBy: text("uploaded_by").notNull(),
    uploadedAt: timestamp("uploaded_at", { withTimezone: true }).defaultNow().notNull(),
    validatedBy: text("validated_by"),
    validatedAt: timestamp("validated_at", { withTimezone: true }),
    /**
     * A date, not a timestamp. Every French administrative deadline is a day,
     * and with an instant an org validated at 14:32 would watch the block appear
     * mid-afternoon of a day it still believed it had.
     */
    validUntil: date("valid_until"),
    /**
     * This signature was demanded by the BDE (a new template version, or a
     * passation), not chosen. Renewal then anchors on the previous expiry with
     * no 60-day carry-over cap, so the association is not charged days for a
     * decision it did not make.
     */
    forcedRenewal: boolean("forced_renewal").notNull().default(false),
    rejectionReason: text("rejection_reason"),
    supersededBy: uuid("superseded_by").references((): AnyPgColumn => acCharters.id, {
      onDelete: "set null",
    }),
  },
  (t) => ({
    // One open submission per org, mirroring app_submissions_one_open_uniq.
    uniqOnePending: uniqueIndex("ac_charters_one_pending_uniq")
      .on(t.orgId)
      .where(sql`"status" = 'PENDING' AND "deleted_at" IS NULL`),
    /**
     * One live charter per org. This is not decoration: two BDE members
     * validating two different pending charters at the same moment would
     * otherwise leave two ACTIVE rows with different `validUntil` values and no
     * defined answer for which one the write block reads. The constraint turns
     * that race into a violation the service reports as "Cette charte a déjà
     * été traitée".
     */
    uniqOneActive: uniqueIndex("ac_charters_one_active_uniq")
      .on(t.orgId)
      .where(sql`"status" = 'ACTIVE' AND "deleted_at" IS NULL`),
    idxOrgStatus: index("ac_charters_org_status_idx").on(t.orgId, t.status),
    // Powers the BDE compliance board, which sorts every association by deadline.
    idxDeadline: index("ac_charters_deadline_idx")
      .on(t.validUntil)
      .where(sql`"status" = 'ACTIVE' AND "deleted_at" IS NULL`),
  }),
);

export type AcCharter = typeof acCharters.$inferSelect;
export type NewAcCharter = typeof acCharters.$inferInsert;
