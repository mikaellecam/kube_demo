import {
  check,
  date,
  index,
  pgEnum,
  pgTable,
  smallint,
  text,
  time,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { baseColumns } from "@common/database/base-columns";
import { organizations } from "@modules/organizations/entities/organization.schema";
import { acMandates } from "@modules/organizations/entities/ac-mandate.schema";
import { acPoles } from "@modules/ac-structure/entities/ac-pole.schema";

/**
 * The meetings an A&C holds: statutory assemblies (AGO, AGE, AGM), the conseil
 * d'administration, and the ordinary bureau and pôle meetings.
 *
 * The table keeps its original name. It started as general assemblies only, and
 * renaming it now would drag the document join, the service, the controller, the
 * DTOs and the dashboard hooks along for nothing: the name is never rendered.
 * Every user-facing string calls these "réunions".
 */
export const acAssemblyKindEnum = pgEnum("ac_assembly_kind", [
  "AGO",
  "AGE",
  "AGM",
  "CA",
  "BUREAU",
  "POLE",
  "AUTRE",
]);

/**
 * An organization's own meeting, and the thing its procès verbal and bilans
 * hang off.
 *
 * Deliberately NOT the platform `events` table. A platform event is
 * student-facing, BDE-moderated and published to the mobile app; a meeting is an
 * internal formality that concerns the members and, for an AG, the préfecture.
 * Reusing `events` would force every AG through content moderation and surface
 * it to students, which is neither wanted nor harmless. The two are brought back
 * together only for display, by `modules/ac-timeline`.
 *
 * `heldOn` stays a `date` and stays the canonical day. It is the sort key, the
 * index, and what `mandateCovering()` compares against `ac_mandates.passationDate`
 * (also a date). The time of day is a separate nullable `time`, so the day lives
 * in exactly one column and cannot drift from a parallel timestamp, and a room
 * on campus carries no timezone question.
 *
 * The quorum rule is STAMPED here at creation from the org's default for the
 * kind, not read back through `ac_quorum_rules` at display time. Editing the
 * org's default next year must not retroactively rewrite whether a past AG was
 * quorate.
 */
export const acAssemblies = pgTable(
  "ac_assemblies",
  {
    ...baseColumns,
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    /** Suggested from `heldOn` at creation, overridable. */
    mandateId: uuid("mandate_id").references(() => acMandates.id, { onDelete: "set null" }),
    kind: acAssemblyKindEnum("kind").notNull(),
    /** NO ACTION for the same reason as ac_member_roles.pole_id: an org delete
     * cascades along two paths to this table and RESTRICT would abort it
     * intermittently. A pôle is archived, never hard-deleted, in practice. */
    poleId: uuid("pole_id").references(() => acPoles.id, { onDelete: "no action" }),
    heldOn: date("held_on").notNull(),
    startTime: time("start_time"),
    endTime: time("end_time"),
    location: text("location"),
    title: text("title"),
    notes: text("notes"),
    /** Both null = this meeting carries no quorum rule. */
    quorumNumerator: smallint("quorum_numerator"),
    quorumDenominator: smallint("quorum_denominator"),
  },
  (t) => ({
    idxOrgHeld: index("ac_assemblies_org_held_idx").on(t.orgId, t.heldOn),
    idxMandate: index("ac_assemblies_mandate_idx").on(t.mandateId),
    idxPole: index("ac_assemblies_pole_idx").on(t.poleId),
    // Trivially satisfied (id is the PK). Exists only as the target of
    // ac_assembly_attendance's composite FK, which is what stops an attendance
    // line from drifting away from its meeting's org.
    uniqIdOrg: unique("ac_assemblies_id_org_uniq").on(t.id, t.orgId),
    // A quorum is a fraction or it is nothing. Half a rule would render as a
    // ratio against a null and read as "not quorate" rather than "no rule".
    quorumPairChk: check(
      "ac_assemblies_quorum_pair_chk",
      sql`("quorum_numerator" IS NULL AND "quorum_denominator" IS NULL) OR ("quorum_numerator" IS NOT NULL AND "quorum_denominator" > 0 AND "quorum_numerator" <= "quorum_denominator")`,
    ),
    // ponytail: "only a POLE meeting carries a pole_id" is enforced in
    // AcAssembliesService, not by a CHECK. A CHECK naming 'POLE' cannot be
    // created in the migration that adds that label: drizzle runs every pending
    // migration in ONE transaction (pg-core/dialect.js), and Postgres refuses to
    // use a value added by ALTER TYPE ... ADD VALUE before that transaction
    // commits. Upgrade path: add the constraint in any later migration, once
    // 0082 has committed.
  }),
);

export type AcAssembly = typeof acAssemblies.$inferSelect;
export type NewAcAssembly = typeof acAssemblies.$inferInsert;
