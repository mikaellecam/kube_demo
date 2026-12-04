import { Inject, Injectable } from "@nestjs/common";
import { and, eq, isNull } from "drizzle-orm";
import { DATABASE_CONNECTION, type Database } from "@common/database/database.module";
import { acQuorumRules } from "../entities/ac-quorum-rule.schema";
import type { AssemblyKind } from "../dto/ac-assembly.dto";
import type { QuorumRuleDto, UpsertQuorumRuleDto } from "../dto/ac-quorum-rule.dto";

/**
 * An org's default quorum per kind of meeting, transcribed from its statuts.
 *
 * These are defaults only. `AcAssembliesService.create` copies the pair onto the
 * meeting and nothing reads back through here afterwards, so editing a rule
 * never changes the verdict on a meeting already held.
 */
@Injectable()
export class AcQuorumRulesService {
  constructor(@Inject(DATABASE_CONNECTION) private readonly db: Database) {}

  async list(orgId: string): Promise<QuorumRuleDto[]> {
    const rows = await this.db
      .select()
      .from(acQuorumRules)
      .where(and(eq(acQuorumRules.orgId, orgId), isNull(acQuorumRules.deletedAt)));
    return rows.map((r) => ({
      kind: r.kind,
      numerator: r.numerator,
      denominator: r.denominator,
    }));
  }

  async forKind(
    orgId: string,
    kind: AssemblyKind,
  ): Promise<{ numerator: number; denominator: number } | null> {
    const [row] = await this.db
      .select({ numerator: acQuorumRules.numerator, denominator: acQuorumRules.denominator })
      .from(acQuorumRules)
      .where(
        and(
          eq(acQuorumRules.orgId, orgId),
          eq(acQuorumRules.kind, kind),
          isNull(acQuorumRules.deletedAt),
        ),
      )
      .limit(1);
    return row ?? null;
  }

  /**
   * Revive-or-insert rather than a plain insert. The unique index is partial on
   * `deleted_at IS NULL`, so a rule that was removed and is being set again does
   * not collide, and reviving the same row keeps its history instead of
   * accumulating a tombstone per edit.
   */
  async upsert(
    orgId: string,
    kind: AssemblyKind,
    dto: UpsertQuorumRuleDto,
  ): Promise<QuorumRuleDto> {
    const [existing] = await this.db
      .select({ id: acQuorumRules.id })
      .from(acQuorumRules)
      .where(and(eq(acQuorumRules.orgId, orgId), eq(acQuorumRules.kind, kind)))
      .limit(1);

    if (existing) {
      await this.db
        .update(acQuorumRules)
        .set({
          numerator: dto.numerator,
          denominator: dto.denominator,
          deletedAt: null,
          updatedAt: new Date(),
        })
        .where(eq(acQuorumRules.id, existing.id));
    } else {
      await this.db.insert(acQuorumRules).values({
        orgId,
        kind,
        numerator: dto.numerator,
        denominator: dto.denominator,
      });
    }
    return { kind, numerator: dto.numerator, denominator: dto.denominator };
  }

  async remove(orgId: string, kind: AssemblyKind): Promise<{ kind: AssemblyKind }> {
    await this.db
      .update(acQuorumRules)
      .set({ deletedAt: new Date(), updatedAt: new Date() })
      .where(
        and(
          eq(acQuorumRules.orgId, orgId),
          eq(acQuorumRules.kind, kind),
          isNull(acQuorumRules.deletedAt),
        ),
      );
    return { kind };
  }
}
