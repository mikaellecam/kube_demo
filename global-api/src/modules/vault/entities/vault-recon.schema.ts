import {
  index,
  integer,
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

/**
 * What a reconciliation finding says. Ordered by how much it matters, which is
 * also the order the dashboard sorts by.
 *
 * The first two are the reason this module exists. Vaultwarden holds no keys and
 * cannot decrypt anything, and the backups hold only ciphertext, so a coffre
 * whose last owner graduates is gone permanently. Nothing else in the estate
 * notices an organization drifting into that state; this does.
 *
 * The rest are hygiene: people who left a bureau and stayed in its coffre,
 * invitations nobody accepted, coffres whose name no longer matches an org.
 */
export const vaultReconFindingKindEnum = pgEnum("vault_recon_finding_kind", [
  /** Fewer than two CONFIRMED owners. One graduation from unrecoverable. */
  "SINGLE_OWNER",
  /** The BDE break-glass account is not an owner of this coffre. */
  "NO_BREAK_GLASS",
  /** In the coffre, on no current roster for that organization. */
  "STALE_MEMBER",
  /** Holds a bureau role in the current mandate, absent from the coffre. */
  "MISSING_ACCOUNT",
  /** Invited long ago, never accepted. */
  "PENDING_INVITE",
  /** A coffre whose name matches no organization in the platform. */
  "UNMATCHED_ORG",
  /** Account disabled, or no device activity since it was created. */
  "INACTIVE_ACCOUNT",
]);

/**
 * One pass of the reconciliation.
 *
 * `snapshotAt` is the moment the Vaultwarden export was taken, NOT when this ran.
 * It is the idempotency key: the export is produced once a night by the backup
 * pipeline, so a retry, an overlapping timer or a hand-run against the same
 * export must not produce a second set of findings. The partial unique below
 * makes that a no-op rather than a duplicate, the same way the charter reminder
 * sweep leans on a constraint instead of a lock.
 *
 * There is no status column. A run row is written only after the diff completes,
 * so the column could only ever hold one value; a failed pass leaves no row and
 * is visible instead through the script's exit code and its staleness metric.
 */
export const vaultReconRuns = pgTable(
  "vault_recon_runs",
  {
    ...baseColumns,

    /** When the source export was generated, from the export itself. */
    snapshotAt: timestamp("snapshot_at", { withTimezone: true }).notNull(),

    /** Coffres seen in the export. */
    orgCount: integer("org_count").notNull().default(0),
    /** Memberships seen, across all coffres. */
    membershipCount: integer("membership_count").notNull().default(0),
    /** Denormalised, so the list page needs no per-run aggregate. */
    findingCount: integer("finding_count").notNull().default(0),
    /** SINGLE_OWNER + NO_BREAK_GLASS. The number that must not be scrolled past. */
    criticalCount: integer("critical_count").notNull().default(0),

    /** Per-kind tallies and anything else worth keeping without a findings scan. */
    summary: jsonb("summary").notNull().default({}),
  },
  (t) => ({
    uniqSnapshot: uniqueIndex("vault_recon_runs_snapshot_uniq")
      .on(t.snapshotAt)
      .where(sql`deleted_at IS NULL`),
  }),
);

/**
 * One thing a human should look at, belonging to one run.
 *
 * `orgId` is nullable on purpose: an UNMATCHED_ORG finding is precisely the case
 * where no organization could be resolved, and dropping those rows would hide
 * the coffres most likely to have been forgotten.
 */
export const vaultReconFindings = pgTable(
  "vault_recon_findings",
  {
    ...baseColumns,

    runId: uuid("run_id")
      .notNull()
      .references(() => vaultReconRuns.id, { onDelete: "cascade" }),

    kind: vaultReconFindingKindEnum("kind").notNull(),

    /** The resolved organization, when the coffre name matched one. */
    orgId: uuid("org_id").references(() => organizations.id, { onDelete: "set null" }),
    /** The coffre's name as Vaultwarden spells it, always present. */
    vaultOrgName: text("vault_org_name").notNull(),

    /** The person the finding is about, when it is about a person. */
    email: text("email"),
    personName: text("person_name"),

    /** Kind-specific context: role, invite age, owner count, and so on. */
    detail: jsonb("detail").notNull().default({}),
  },
  (t) => ({
    // Every read is "the findings of one run", so the run is the leading column.
    idxRun: index("vault_recon_findings_run_idx").on(t.runId, t.kind),
  }),
);

export type VaultReconRun = typeof vaultReconRuns.$inferSelect;
export type NewVaultReconRun = typeof vaultReconRuns.$inferInsert;
export type VaultReconFinding = typeof vaultReconFindings.$inferSelect;
export type NewVaultReconFinding = typeof vaultReconFindings.$inferInsert;
