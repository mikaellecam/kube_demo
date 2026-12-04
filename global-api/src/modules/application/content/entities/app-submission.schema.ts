import {
  index,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { baseColumns } from "@common/database/base-columns";
import { organizations } from "@modules/organizations/entities/organization.schema";
import type { AcLinkKind } from "../dto/app-submission.dto";

/** What kind of app content a submission carries. Extensible: a new app-facing
 *  content type (events, announcements…) adds a value + a payload shape. */
export const appSubmissionKindEnum = pgEnum("app_submission_kind", ["AC_PROFILE", "AC_DETAIL"]);

/** Moderation lifecycle. Live content = the latest APPROVED row per (kind, org). */
export const appSubmissionStatusEnum = pgEnum("app_submission_status", [
  "DRAFT",
  "PENDING",
  "APPROVED",
  "REJECTED",
]);

/**
 * Content of an AC_PROFILE submission — the A&C "card" shown in the mobile
 * directory. `logoUrl` is set by the A&C (uploaded via the files service from
 * their dashboard space); both fields are validated by the BDE before they go
 * live, so nothing reaches students unreviewed.
 */
export interface AcProfilePayload {
  shortDescription: string | null;
  logoUrl: string | null;
  /** Up to 5 https links (GENERAL-193). Absent on rows written before it. */
  links?: { kind: AcLinkKind; url: string }[];
}

/**
 * Content of an AC_DETAIL submission — the A&C "detail page" (opened from a card).
 * `images` is the carousel (ordered URLs); `mainText` is the multi-paragraph body
 * (paragraphs separated by blank lines). Designed to grow: more fields can be
 * added to this jsonb payload without a migration as A&C customisation expands.
 */
export interface AcDetailPayload {
  images: string[];
  mainText: string;
  /** Cover image, a relative `/api/...` path (GENERAL-193). Absent on rows written before it. */
  coverUrl?: string | null;
}

/** Discriminated union over the fiche sections (extend as kinds are added). */
export type AppSubmissionPayload = AcProfilePayload | AcDetailPayload;

/**
 * Generic moderation pipeline for any content shown in the mobile application.
 * An author (an A&C, for now) writes a whole-unit `payload`, submits it, and the
 * BDE validates it before it goes live.
 *
 * The live content for a (kind, orgId) is the most recent APPROVED row; DRAFT
 * and PENDING rows never reach the app. The partial unique index keeps at most
 * one open (DRAFT|PENDING) submission per (kind, orgId) — a single working copy
 * — while APPROVED/REJECTED rows accumulate as immutable history.
 */
export const appSubmissions = pgTable(
  "app_submissions",
  {
    ...baseColumns,
    kind: appSubmissionKindEnum("kind").notNull(),
    /** Owning A&C org. Required for AC_PROFILE; nullable for future global content. */
    orgId: uuid("org_id").references(() => organizations.id, { onDelete: "cascade" }),
    status: appSubmissionStatusEnum("status").notNull().default("DRAFT"),
    /** Whole-unit content snapshot (validated per kind on write). */
    payload: jsonb("payload").$type<AppSubmissionPayload>().notNull(),
    submittedBy: text("submitted_by"),
    submittedAt: timestamp("submitted_at", { withTimezone: true }),
    reviewedBy: text("reviewed_by"),
    reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
    rejectionReason: text("rejection_reason"),
    publishedAt: timestamp("published_at", { withTimezone: true }),
  },
  (t) => ({
    oneOpenPerOrg: uniqueIndex("app_submissions_one_open_uniq")
      .on(t.kind, t.orgId)
      .where(sql`"status" in ('DRAFT', 'PENDING') and "deleted_at" is null`),
    idxLive: index("app_submissions_live_idx").on(t.kind, t.orgId, t.status),
    idxStatus: index("app_submissions_status_idx").on(t.status),
  }),
);

export type AppSubmission = typeof appSubmissions.$inferSelect;
export type NewAppSubmission = typeof appSubmissions.$inferInsert;
