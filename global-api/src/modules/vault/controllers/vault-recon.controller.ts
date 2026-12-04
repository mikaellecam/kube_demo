import { Controller, Get, Inject, Query } from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiPropertyOptional, ApiTags } from "@nestjs/swagger";
import { IsIn, IsOptional, IsUUID } from "class-validator";
import { and, desc, eq, isNull, sql, type SQL } from "drizzle-orm";
import { AllowGroups } from "@common/auth/decorators/groups.decorator";
import { AuthGroup } from "@common/auth/types";
import { DATABASE_CONNECTION, type Database } from "@common/database/database.module";
import { PaginationQueryDto } from "@common/dto/pagination.dto";
import { organizations } from "@modules/organizations/entities/organization.schema";
import {
  vaultReconFindingKindEnum,
  vaultReconFindings,
  vaultReconRuns,
} from "../entities/vault-recon.schema";

const FINDING_KINDS = vaultReconFindingKindEnum.enumValues;

class FindingQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ description: "Run to read. Defaults to the most recent one." })
  @IsOptional()
  @IsUUID()
  runId?: string;

  @ApiPropertyOptional({ enum: FINDING_KINDS })
  @IsOptional()
  @IsIn(FINDING_KINDS)
  kind?: (typeof FINDING_KINDS)[number];
}

/**
 * The coffres report. Read-only, and there is no write route here by design:
 * nothing in this module can act on Vaultwarden, because adding a member to an
 * organization means re-encrypting that organization's key to the new member's
 * public key, which only a client holding the key can do. A backend able to do
 * it would be a backend able to read every coffre.
 */
@ApiTags("vault")
@ApiBearerAuth()
@Controller("vault/recon")
@AllowGroups(AuthGroup.BDI)
export class VaultReconController {
  constructor(@Inject(DATABASE_CONNECTION) private readonly db: Database) {}

  @Get("latest")
  @ApiOperation({ summary: "The most recent reconciliation run (BDI and bureau tier)" })
  async latest() {
    const [run] = await this.db
      .select()
      .from(vaultReconRuns)
      .where(isNull(vaultReconRuns.deletedAt))
      .orderBy(desc(vaultReconRuns.snapshotAt))
      .limit(1);
    return run ?? null;
  }

  @Get("findings")
  @ApiOperation({ summary: "Findings of a run, most severe first" })
  async findings(@Query() query: FindingQueryDto) {
    const page = query.page ?? 1;
    const limit = query.limit ?? 100;

    let runId = query.runId;
    if (!runId) {
      const [run] = await this.db
        .select({ id: vaultReconRuns.id })
        .from(vaultReconRuns)
        .where(isNull(vaultReconRuns.deletedAt))
        .orderBy(desc(vaultReconRuns.snapshotAt))
        .limit(1);
      if (!run) return { data: [], total: 0, page, limit, totalPages: 1 };
      runId = run.id;
    }

    const conditions: SQL[] = [
      eq(vaultReconFindings.runId, runId),
      isNull(vaultReconFindings.deletedAt),
    ];
    if (query.kind) conditions.push(eq(vaultReconFindings.kind, query.kind));
    const where = and(...conditions);

    // The enum is declared worst-first, so its ordinal IS the severity order and
    // the page needs no sort map of its own.
    const bySeverity = sql`${vaultReconFindings.kind}::text::vault_recon_finding_kind`;

    const [rows, totalRows] = await Promise.all([
      this.db
        .select({
          id: vaultReconFindings.id,
          kind: vaultReconFindings.kind,
          orgId: vaultReconFindings.orgId,
          orgName: organizations.name,
          vaultOrgName: vaultReconFindings.vaultOrgName,
          email: vaultReconFindings.email,
          personName: vaultReconFindings.personName,
          detail: vaultReconFindings.detail,
        })
        .from(vaultReconFindings)
        .leftJoin(organizations, eq(organizations.id, vaultReconFindings.orgId))
        .where(where)
        .orderBy(bySeverity, vaultReconFindings.vaultOrgName)
        .limit(limit)
        .offset((page - 1) * limit),
      this.db
        .select({ count: sql<number>`count(*)::int` })
        .from(vaultReconFindings)
        .where(where),
    ]);

    const total = totalRows[0]?.count ?? 0;
    return { data: rows, total, page, limit, totalPages: Math.ceil(total / limit) || 1 };
  }
}
