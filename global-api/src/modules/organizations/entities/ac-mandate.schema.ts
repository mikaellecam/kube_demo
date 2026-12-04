import { date, index, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { baseColumns } from "@common/database/base-columns";
import { orgMemberships } from "@modules/memberships/entities/org-membership.schema";
import { user } from "@common/auth/entities/user.schema";
import { organizations } from "./organization.schema";

/**
 * One term of office for an A&C organization: the year, the handover date, and
 * who was president.
 *
 * Lives in the shared organizations domain rather than in the Documents module
 * that introduced it, because a mandate is an org-lifecycle fact and the
 * announced A&C rehaul (events timeline, org treasury, member space) will all
 * want to bucket by it. Documents merely became the first consumer.
 *
 * `mandateYear` reuses the same "YYYY-YYYY" string as `org_memberships`, so a
 * mandate joins to its roster without a new key. Validate it through
 * `MandateService.parseMandate` on the way in.
 */
export const acMandates = pgTable(
  "ac_mandates",
  {
    ...baseColumns,
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    mandateYear: text("mandate_year").notNull(),
    /** The AGO at which this bureau handed over. NULL while the term is running. */
    passationDate: date("passation_date"),
    /**
     * When the platform was TOLD about the handover, stamped by the service on
     * the NULL-to-set transition of `passationDate` and never accepted from a
     * DTO.
     *
     * The charter's "a re-signer" grace is anchored here, not on
     * `passationDate`, and the distinction is load-bearing: a secretary entering
     * last May's handover in November would otherwise put the block date five
     * months in the past and write-block the org the instant they hit save, with
     * no warning and no reminder ever sent. Anchoring on the moment we learned
     * gives every org the full 30 days no matter how late the paperwork is.
     */
    passationRecordedAt: timestamp("passation_recorded_at", { withTimezone: true }),
    /** The roster row of the president, when they are a linked student. */
    presidentMembershipId: uuid("president_membership_id").references(() => orgMemberships.id, {
      onDelete: "set null",
    }),
    /**
     * The president's name as plain text, used when they have no account yet.
     *
     * An earlier version of this comment said the link must never be required
     * because roster writes are what the charter block suspends. That is no
     * longer true: the roster routes carry `@AllowWhileCharterBlocked()`, so a
     * blocked org can name its new president. The reason the FALLBACK still
     * exists is different and still real, and it bites hardest at the rentrée:
     * an incoming bureau may have nobody who has logged in yet, and the mandate
     * gates most document filing, so requiring a linked account would stop an
     * association recording the very term it is trying to start.
     *
     * The API requires ONE of the two per officer. Hard enforcement of a real
     * account waits for user management.
     *
     * Note this is NOT the same field as `ac_charters.signed_president_name`,
     * which is a legal snapshot of who signed on a given day and must stay free
     * text so it survives roster edits and GDPR anonymisation.
     */
    presidentName: text("president_name"),
    /** The roster row of the treasurer, when they are a linked student. */
    treasurerMembershipId: uuid("treasurer_membership_id").references(() => orgMemberships.id, {
      onDelete: "set null",
    }),
    /** The treasurer's name as plain text. Same fallback rule as the president. */
    treasurerName: text("treasurer_name"),
    /**
     * When the passation roster batch was run for this mandate: the moment the
     * outgoing effectif was carried into its successor and the leavers became
     * alumni.
     *
     * Set once, and it is what re-locks the batch afterwards. It is CLEARED in
     * the same branch that clears `passationRecordedAt` when the handover date
     * is removed: a date entered by mistake must be fully undoable, and without
     * the reset the unlock condition (passation date arrived AND this still
     * NULL) could never be true again for that mandate, with no UI to fix it.
     */
    rosterCarriedAt: timestamp("roster_carried_at", { withTimezone: true }),
    recordedBy: text("recorded_by").references(() => user.id, { onDelete: "set null" }),
    notes: text("notes"),
  },
  (t) => ({
    // Partial, not plain: archiving a mandate must free its year, or re-creating
    // one after a mistaken delete hits a unique violation with no way out. Same
    // lesson as the student archive lockout (migration 0054).
    uniqOrgYear: uniqueIndex("ac_mandates_org_year_uniq")
      .on(t.orgId, t.mandateYear)
      .where(sql`"deleted_at" IS NULL`),
    // The charter status query takes max(passation_recorded_at) per org.
    idxOrgPassation: index("ac_mandates_org_passation_idx").on(t.orgId, t.passationRecordedAt),
    idxOrgYear: index("ac_mandates_org_year_idx").on(t.orgId, t.mandateYear),
  }),
);

export type AcMandate = typeof acMandates.$inferSelect;
export type NewAcMandate = typeof acMandates.$inferInsert;
