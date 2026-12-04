import {
  date,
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
import { organizations } from "@modules/organizations/entities/organization.schema";
import { acCharters } from "./ac-charter.schema";

/** Which rung of the ladder this reminder was. MANUAL is a BDE member relancing by hand. */
export const acCharterReminderKindEnum = pgEnum("ac_charter_reminder_kind", [
  "T_MINUS_30",
  "T_MINUS_7",
  "EXPIRED",
  "BLOCKED",
  "MANUAL",
]);

/**
 * Who was chased about which deadline, when, and at which address.
 *
 * Two jobs. It is the audit trail for a rule with a real consequence, so nobody
 * can be blocked while claiming they were never told. And its partial unique
 * index is the idempotency key that makes the daily sweep safe to run twice,
 * which is what lets the sweep be a plain host timer with no leader election and
 * makes double-clicking "Relancer" a no-op.
 *
 * `deadlineOn` is part of that key rather than just context: a renewed charter
 * has a NEW deadline, so it legitimately earns a fresh T-30 without the index
 * suppressing it. `error` is excluded from the key so a send that threw stays
 * retryable, which matters because MailService throws and one unreachable
 * address must not consume an org's only reminder.
 */
export const acCharterReminders = pgTable(
  "ac_charter_reminders",
  {
    ...baseColumns,
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    /** NULL when the org has never signed and so has no charter row yet. */
    charterId: uuid("charter_id").references(() => acCharters.id, { onDelete: "set null" }),
    kind: acCharterReminderKindEnum("kind").notNull(),
    /** The deadline this reminder was about. Part of the idempotency key. */
    deadlineOn: date("deadline_on").notNull(),
    /** The address actually used, snapshotted. contact_email may change later. */
    sentTo: text("sent_to").notNull(),
    /** "EMAIL" or "IN_APP". */
    channel: text("channel").notNull(),
    /** NULL for the automated sweep, a user id for a hand-sent relance. */
    sentBy: text("sent_by"),
    sentAt: timestamp("sent_at", { withTimezone: true }).defaultNow().notNull(),
    /** Set when the send threw. Such a row does not count as delivered. */
    error: text("error"),
  },
  (t) => ({
    uniqOnce: uniqueIndex("ac_charter_reminders_once_uniq")
      .on(t.orgId, t.kind, t.deadlineOn)
      .where(sql`"deleted_at" IS NULL AND "error" IS NULL AND "kind" <> 'MANUAL'`),
    idxOrg: index("ac_charter_reminders_org_idx").on(t.orgId, t.sentAt),
  }),
);

export type AcCharterReminder = typeof acCharterReminders.$inferSelect;
export type NewAcCharterReminder = typeof acCharterReminders.$inferInsert;
