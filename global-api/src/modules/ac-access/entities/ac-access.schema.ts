import { sql } from "drizzle-orm";
import { index, pgEnum, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { user } from "@common/auth/entities/user.schema";
import { organizations } from "@modules/organizations/entities/organization.schema";
import { students } from "@modules/students/entities/student.schema";
import { grantLevelEnum } from "@modules/permissions/entities/permission-grant.schema";

/** How the access came to exist. Drives audit/UX, never authorization. */
export const acAccessGrantedViaEnum = pgEnum("ac_access_granted_via", ["INVITE", "ORG", "BDE"]);

/**
 * Who may act for an A&C on the dashboard, with their OWN login.
 *
 * Replaces the shared `a&c-account` service login per org, whose actions were
 * anonymous. A person holding a live row here can pick the org on the dashboard;
 * SessionGuard then resolves their request as `AC_ACCOUNT` + that `orgId`, so every
 * existing org-scoped check applies unchanged while `sub` stays their own id and
 * the audit log names the human.
 *
 * Keyed on the PERSON (`students.id`), not the login: a BDE member's Google login
 * and their student login both answer for the same fiche, and the roster this is
 * granted from is keyed the same way.
 */
export const acAccess = pgTable(
  "ac_access",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    studentId: uuid("student_id")
      .notNull()
      .references(() => students.id, { onDelete: "cascade" }),
    grantedVia: acAccessGrantedViaEnum("granted_via").notNull(),
    /**
     * What this person may do in each module of the org's space, set by the
     * officers when they give access (GENERAL-108). NULL is no access at all:
     * the module is hidden and every route of it refuses. Read shows the pages;
     * write is every create, edit, delete, submit, send, validate and import.
     *
     * Per module rather than one level, because the populations differ. Anyone
     * on the bureau may need to post an event; the accounts are the trésorier's
     * and the président's, and a claimant's IBAN is not something a whole
     * rotating bureau should reach.
     *
     * The président and trésorier hold write on all of them by ROLE, computed live
     * (`AcAccessService.allows`), never stamped here: a passation moves it with
     * the role. Never mirrored into `permission_grants` either, see the A&C
     * access page on Plane for why an A&C must never hold a module grant.
     */
    applicationLevel: grantLevelEnum("application_level"),
    eventsLevel: grantLevelEnum("events_level"),
    treasuryLevel: grantLevelEnum("treasury_level"),
    organisationLevel: grantLevelEnum("organisation_level"),
    /** The org's own inventory (GENERAL-186). */
    inventoryLevel: grantLevelEnum("inventory_level"),
    grantedBy: text("granted_by").references(() => user.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    revokedBy: text("revoked_by").references(() => user.id, { onDelete: "set null" }),
  },
  (t) => ({
    // Partial, not plain: a revoked row must not reserve the (org, person) slot,
    // or somebody removed once could never be given access again. Same lesson as
    // the student archive lockout (migration 0054).
    uniqOrgStudent: uniqueIndex("ac_access_org_student_live_uniq")
      .on(t.orgId, t.studentId)
      .where(sql`"revoked_at" IS NULL`),
    idxStudent: index("ac_access_student_live_idx")
      .on(t.studentId)
      .where(sql`"revoked_at" IS NULL`),
  }),
);

export type AcAccess = typeof acAccess.$inferSelect;
