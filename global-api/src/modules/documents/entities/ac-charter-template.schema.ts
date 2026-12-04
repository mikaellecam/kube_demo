import {
  check,
  date,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { baseColumns } from "@common/database/base-columns";
import { organizationTypeEnum } from "@modules/organizations/entities/organization.schema";

/**
 * The blank charter the BDE publishes and every organization downloads, prints,
 * signs and uploads back. ONE PER ORGANIZATION TYPE, each versioned separately.
 *
 * Clubs and associations sign different documents, so `org_type` is part of the
 * identity of a template rather than a filter on it: the version counter, the
 * "in force" constraint and the supersede sweep are all scoped to it. Without
 * that scoping a club charter uploaded after an association one becomes "v2" of
 * a single global series and, on publish, silently retires the association's.
 *
 * `organizationTypeEnum` is reused rather than a narrower enum of its own,
 * because `charter-facts` joins this column straight against
 * `organizations.type` and Postgres has no equality operator between two
 * distinct enum types. A CHECK constraint carries the narrowing instead: the
 * UMBRELLA row is the BDE itself and signs nothing.
 *
 * A row with a NULL `publishedAt` is a draft and is inert. That is what makes
 * the whole feature safe to deploy with no backfill: `computeCharterStatus`
 * returns NOT_APPLICABLE while no template is in force for an org's type, so the
 * platform-wide write block structurally cannot fire before there is something
 * to sign. Publishing the association charter therefore leaves every club
 * untouched, and vice versa.
 *
 * `resignBy` is invalidation trigger 1. Setting it on a newly published version
 * forces every organization OF THAT TYPE still holding a signature against an
 * older version to re-sign by that date. Leaving it NULL is the least disruptive
 * default: orgs pick the new version up at their own natural expiry. Publishing
 * writes THIS row only and never touches an org's `validUntil`, so a wrong date
 * is undone by editing one row rather than by reversing a bulk update.
 */
export const acCharterTemplates = pgTable(
  "ac_charter_templates",
  {
    ...baseColumns,
    /**
     * Which organizations sign this document. Never UMBRELLA, enforced by
     * `ac_charter_templates_org_type_check` at the database.
     */
    orgType: organizationTypeEnum("org_type").notNull(),
    version: integer("version").notNull(),
    label: text("label").notNull(),
    /** Bucket-relative, never names a storage root. */
    filePath: text("file_path").notNull(),
    filename: text("filename").notNull(),
    /** Sniffed from the leading bytes, never the client's Content-Type. */
    mimeType: text("mime_type").notNull(),
    fileSize: integer("file_size").notNull(),
    /**
     * The same charter as an editable Word file, offered for download next to
     * the PDF. Optional, and attachable after publishing: it is a convenience
     * copy, the file above stays the reference. The type is always DOCX.
     */
    docxPath: text("docx_path"),
    docxFilename: text("docx_filename"),
    docxSize: integer("docx_size"),
    /** NULL = draft, not in force. */
    publishedAt: timestamp("published_at", { withTimezone: true }),
    /** Optional forced re-sign deadline. A date, because the deadline is a day. */
    resignBy: date("resign_by"),
    supersededAt: timestamp("superseded_at", { withTimezone: true }),
    publishedBy: text("published_by"),
    notes: text("notes"),
  },
  (t) => ({
    /**
     * Per type, so the club series and the association series are numbered
     * independently and the first club charter is v1 rather than v2 of the
     * association's.
     */
    uniqVersion: uniqueIndex("ac_charter_templates_version_uniq")
      .on(t.orgType, t.version)
      .where(sql`"deleted_at" IS NULL`),
    /**
     * One-row-per-type partial unique: at most one template is ever in force for
     * clubs and one for associations. The charter status query joins this table
     * on `org_type` alone, so without this a second published row of the same
     * type would fan the join out and silently double every affected org's
     * status.
     */
    uniqCurrent: uniqueIndex("ac_charter_templates_current_uniq")
      .on(t.orgType)
      .where(sql`"published_at" IS NOT NULL AND "superseded_at" IS NULL AND "deleted_at" IS NULL`),
    idxPublished: index("ac_charter_templates_published_idx").on(t.publishedAt),
    orgTypeCheck: check("ac_charter_templates_org_type_check", sql`"org_type" <> 'UMBRELLA'`),
  }),
);

export type AcCharterTemplate = typeof acCharterTemplates.$inferSelect;
export type NewAcCharterTemplate = typeof acCharterTemplates.$inferInsert;
