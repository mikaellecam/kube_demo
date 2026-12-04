import { Inject, Injectable, Logger, ServiceUnavailableException } from "@nestjs/common";
import { readFileSync } from "node:fs";
import { and, eq, isNull, sql } from "drizzle-orm";
import { DATABASE_CONNECTION, type Database } from "@common/database/database.module";
import { envOptional } from "@common/config/env";
import { MandateService } from "@common/mandate/mandate.service";
import { user } from "@common/auth/entities/user.schema";
import { organizations } from "@modules/organizations/entities/organization.schema";
import { orgMemberships } from "@modules/memberships/entities/org-membership.schema";
import { students } from "@modules/students/entities/student.schema";
import { studentIdentities } from "@modules/students/entities/student-identity.schema";
import { acMemberRoles } from "@modules/ac-structure/entities/ac-member-role.schema";
import { acRoles } from "@modules/ac-structure/entities/ac-role.schema";
import { vaultReconFindings, vaultReconRuns } from "../entities/vault-recon.schema";
import {
  CRITICAL_KINDS,
  computeFindings,
  summarize,
  type PlatformOrg,
  type RosterPerson,
  type VaultExport,
} from "../vault-recon.logic";

export interface ReconResult {
  /** True when a run for this snapshot already existed and nothing was written. */
  skipped: boolean;
  runId: string | null;
  snapshotAt: Date | null;
  orgCount: number;
  findingCount: number;
  criticalCount: number;
}

/**
 * Compares who is in each Vaultwarden coffre against who is on the matching
 * organization's current roster, and records what does not line up.
 *
 * The source is the metadata export the nightly backup pipeline writes beside
 * its snapshot, NOT Vaultwarden's admin API: `GET /admin/users` carries no
 * organization membership at all, and the one view that does render HTML rather
 * than JSON. Reading the export also means this module needs no credential for
 * Vaultwarden and can perform no action against it. It reports; a human fixes,
 * inside Vaultwarden, where the keys are.
 */
@Injectable()
export class VaultReconService {
  private readonly logger = new Logger(VaultReconService.name);

  constructor(
    @Inject(DATABASE_CONNECTION) private readonly db: Database,
    private readonly mandate: MandateService,
  ) {}

  async reconcile(now: Date = new Date()): Promise<ReconResult> {
    const path = envOptional("VAULT_EXPORT_PATH");
    if (!path) {
      throw new ServiceUnavailableException(
        "VAULT_EXPORT_PATH n'est pas configuré, le rapprochement des coffres ne peut pas s'exécuter.",
      );
    }

    const data = this.readExport(path);
    const snapshotAt = new Date(data.generatedAt);
    if (Number.isNaN(snapshotAt.getTime())) {
      throw new ServiceUnavailableException(
        `L'export des coffres porte une date illisible : « ${data.generatedAt} ».`,
      );
    }

    // Idempotency by constraint rather than by lock, as the charter sweep does.
    // The export is produced once a night, so a retry, an overlapping timer or a
    // hand-run against the same file must add nothing.
    const [existing] = await this.db
      .select({ id: vaultReconRuns.id })
      .from(vaultReconRuns)
      .where(and(eq(vaultReconRuns.snapshotAt, snapshotAt), isNull(vaultReconRuns.deletedAt)))
      .limit(1);
    if (existing) {
      return {
        skipped: true,
        runId: existing.id,
        snapshotAt,
        orgCount: 0,
        findingCount: 0,
        criticalCount: 0,
      };
    }

    const orgs = await this.loadOrgs();
    const rosters = await this.loadRosters(now);

    const findings = computeFindings({
      export: data,
      orgs,
      rosters,
      breakGlassEmail: envOptional("VAULT_BREAK_GLASS_EMAIL"),
      now,
    });

    const summary = summarize(findings);
    const criticalCount = findings.filter((f) => CRITICAL_KINDS.has(f.kind)).length;
    const orgNames = new Set([...data.memberships.map((m) => m.orgName), ...data.emptyOrgs]);

    const runId = await this.db.transaction(async (tx) => {
      const [run] = await tx
        .insert(vaultReconRuns)
        .values({
          snapshotAt,
          orgCount: orgNames.size,
          membershipCount: data.memberships.length,
          findingCount: findings.length,
          criticalCount,
          summary: { ...summary, accountsWithoutOrg: data.accountsWithoutOrg },
        })
        .returning({ id: vaultReconRuns.id });
      const id = run.id;
      if (findings.length > 0) {
        await tx.insert(vaultReconFindings).values(
          findings.map((f) => ({
            runId: id,
            kind: f.kind,
            orgId: f.orgId,
            vaultOrgName: f.vaultOrgName,
            email: f.email,
            personName: f.personName,
            detail: f.detail,
          })),
        );
      }
      return id;
    });

    this.logger.log(
      `coffres: ${orgNames.size} organisation(s), ${findings.length} constat(s), dont ${criticalCount} critique(s)`,
    );

    return {
      skipped: false,
      runId,
      snapshotAt,
      orgCount: orgNames.size,
      findingCount: findings.length,
      criticalCount,
    };
  }

  /**
   * The export is written by a root-owned job on the same host and is trusted
   * for integrity, but not for shape: a Vaultwarden upgrade that renames a
   * column would otherwise produce an empty membership list, which reads as
   * "every coffre is fine" and is the worst possible failure for this report.
   */
  private readExport(path: string): VaultExport {
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(path, "utf8"));
    } catch (err) {
      throw new ServiceUnavailableException(
        `Export des coffres illisible (${path}) : ${(err as Error).message}`,
      );
    }
    const data = parsed as Partial<VaultExport>;
    if (
      typeof data?.generatedAt !== "string" ||
      !Array.isArray(data.memberships) ||
      !Array.isArray(data.emptyOrgs)
    ) {
      throw new ServiceUnavailableException(
        "Export des coffres malformé : generatedAt, memberships et emptyOrgs sont attendus.",
      );
    }
    return {
      generatedAt: data.generatedAt,
      memberships: data.memberships,
      emptyOrgs: data.emptyOrgs,
      accountsWithoutOrg: data.accountsWithoutOrg ?? 0,
    };
  }

  private async loadOrgs(): Promise<PlatformOrg[]> {
    return this.db
      .select({ id: organizations.id, name: organizations.name })
      .from(organizations)
      .where(isNull(organizations.deletedAt));
  }

  /**
   * Every current member of every organization, with each address the platform
   * knows for them.
   *
   * One person holds several logins here, so a single email column would miss
   * anyone whose coffre account uses a different address from the one on their
   * student record. The subquery gathers the live linked logins; the three
   * columns on `students` add the rest.
   */
  private async loadRosters(now: Date): Promise<Map<string, RosterPerson[]>> {
    const mandateYear = this.mandate.currentAcMandate(now);

    // Same shape as `structuredRoleNamesSql` in org-memberships.service.ts: the
    // structured A&C roles when they exist, the free-text role otherwise.
    const roleNames = sql<string | null>`coalesce(
      (
        SELECT string_agg(${acRoles.name}, ', ' ORDER BY ${acRoles.sortOrder}, ${acRoles.name})
        FROM ${acMemberRoles}
        JOIN ${acRoles} ON ${acRoles.id} = ${acMemberRoles.roleId} AND ${acRoles.deletedAt} IS NULL
        WHERE ${acMemberRoles.membershipId} = ${orgMemberships.id}
      ),
      ${orgMemberships.roleInOrg}
    )`;

    const identityEmails = sql<string | null>`(
      SELECT string_agg(DISTINCT ${user.email}, ',')
      FROM ${studentIdentities}
      JOIN ${user} ON ${user.id} = ${studentIdentities.userId}
      WHERE ${studentIdentities.studentId} = ${students.id}
        AND ${studentIdentities.revokedAt} IS NULL
    )`;

    // `officerKind` is président or trésorier and nothing else, which is exactly
    // the pair the runbook has the BDI invite when a coffre is opened. Read off
    // the assignment rather than the role catalogue: the column is denormalised
    // there behind a composite foreign key to (ac_roles.id, officer_kind), so it
    // cannot drift from the catalogue and needs no join.
    const isOfficer = sql<boolean>`EXISTS (
      SELECT 1 FROM ${acMemberRoles}
      WHERE ${acMemberRoles.membershipId} = ${orgMemberships.id}
        AND ${acMemberRoles.officerKind} IS NOT NULL
    )`;

    const rows = await this.db
      .select({
        orgId: orgMemberships.orgId,
        studentId: students.id,
        firstName: students.firstName,
        lastName: students.lastName,
        schoolEmail: students.schoolEmail,
        personalEmail: students.personalEmail,
        bdeEmail: students.bdeEmail,
        roleInOrg: roleNames,
        identityEmails,
        isOfficer,
      })
      .from(orgMemberships)
      .innerJoin(students, eq(students.id, orgMemberships.studentId))
      .where(
        and(
          eq(orgMemberships.mandateYear, mandateYear),
          isNull(orgMemberships.archivedAt),
          // Students are soft-archived, not soft-deleted. An archived person is
          // no longer on the roster, so their coffre membership SHOULD surface
          // as stale, which is exactly what excluding them here produces.
          isNull(students.archivedAt),
        ),
      );

    const out = new Map<string, RosterPerson[]>();
    for (const row of rows) {
      const emails = [
        row.schoolEmail,
        row.personalEmail,
        row.bdeEmail,
        ...(row.identityEmails?.split(",") ?? []),
      ].filter((e): e is string => Boolean(e && e.trim()));

      const list = out.get(row.orgId) ?? [];
      list.push({
        studentId: row.studentId,
        name: `${row.firstName} ${row.lastName}`.trim(),
        emails,
        roleInOrg: row.roleInOrg,
        isOfficer: row.isOfficer,
      });
      out.set(row.orgId, list);
    }
    return out;
  }
}
