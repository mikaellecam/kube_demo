import {
  boolean,
  doublePrecision,
  index,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { baseColumns } from "@common/database/base-columns";
import { students } from "@modules/students/entities/student.schema";

/**
 * A student-declared colocation (GENERAL-140). Holds the LIVE content only:
 * every field a student writes reaches this row through an approved
 * `coloc_revisions` row, never directly, so nothing unreviewed is ever served.
 *
 * Two visibility flags on purpose, and they never merge: `showOnMap` is the
 * owner's (off until they opt in, and it governs the address too), `isHidden`
 * is the BDE's moderation override, which the owner cannot undo.
 *
 * Not on `places`: the mobile app parses `/api/carte/places` with a strict
 * `source` enum, so a third source would break the map on every installed build.
 */
export const colocs = pgTable(
  "colocs",
  {
    ...baseColumns,
    ownerStudentId: uuid("owner_student_id")
      .notNull()
      .references(() => students.id),
    name: text("name").notNull(),
    description: text("description"),
    logoUrl: text("logo_url"),
    /** Instagram handle, without the @. */
    instagram: text("instagram"),
    /** The geocoded label, e.g. "12 Rue de Famars 59300 Valenciennes". */
    addressLabel: text("address_label").notNull(),
    lat: doublePrecision("lat").notNull(),
    lng: doublePrecision("lng").notNull(),
    showOnMap: boolean("show_on_map").notNull().default(false),
    isHidden: boolean("is_hidden").notNull().default(false),
  },
  (t) => ({
    // A student owns at most one coloc (they live in one place).
    oneLivePerOwner: uniqueIndex("colocs_one_per_owner_uniq")
      .on(t.ownerStudentId)
      .where(sql`"deleted_at" IS NULL`),
  }),
);

export const colocRevisionStatusEnum = pgEnum("coloc_revision_status", [
  "PENDING",
  "APPROVED",
  "REJECTED",
]);

/**
 * The BDE validation queue: one row per request a student sends, a creation
 * (`colocId` null) or an edit of the coloc they own. Approving copies the
 * fields onto `colocs`; until then the last approved version stays live. Rows
 * are kept as history once reviewed; a withdrawn request is soft-deleted.
 */
export const colocRevisions = pgTable(
  "coloc_revisions",
  {
    ...baseColumns,
    colocId: uuid("coloc_id").references(() => colocs.id),
    studentId: uuid("student_id")
      .notNull()
      .references(() => students.id),
    status: colocRevisionStatusEnum("status").notNull().default("PENDING"),
    name: text("name").notNull(),
    description: text("description"),
    logoUrl: text("logo_url"),
    instagram: text("instagram"),
    addressLabel: text("address_label").notNull(),
    lat: doublePrecision("lat").notNull(),
    lng: doublePrecision("lng").notNull(),
    reviewedBy: text("reviewed_by"),
    reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
    rejectionReason: text("rejection_reason"),
  },
  (t) => ({
    // One request in flight per student: a second send replaces the first.
    onePendingPerStudent: uniqueIndex("coloc_revisions_one_pending_uniq")
      .on(t.studentId)
      .where(sql`"status" = 'PENDING' AND "deleted_at" IS NULL`),
    idxStatus: index("coloc_revisions_status_idx").on(t.status),
    idxColoc: index("coloc_revisions_coloc_idx").on(t.colocId),
  }),
);

export type Coloc = typeof colocs.$inferSelect;
export type ColocRevision = typeof colocRevisions.$inferSelect;
