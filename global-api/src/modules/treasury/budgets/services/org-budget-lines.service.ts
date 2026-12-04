import { Inject, Injectable, NotFoundException } from "@nestjs/common";
import { and, asc, eq, isNull } from "drizzle-orm";
import { DATABASE_CONNECTION, type Database } from "@common/database/database.module";
import { spendingEntities } from "@modules/organizations/entities/spending-entity.schema";
import { orgBudgetLines, type OrgBudgetLine } from "../entities/org-budget-line.schema";
import {
  CreateOrgBudgetLineDto,
  UpdateOrgBudgetLineDto,
  type OrgBudgetLineWithActual,
} from "../dto/org-budget-line.dto";

/** What actually happened, keyed by spending entity then direction. */
export type ActualsByEntity = Map<string, { INCOME: number; EXPENSE: number }>;

/**
 * An organization's budget prévisionnel.
 *
 * Owns `org_budget_lines` and nothing else. It deliberately does NOT know where
 * the actuals come from: a club's are the BDE's ledger rows attributed to it, an
 * association's are its own books, and both arrive here already summed as an
 * `ActualsByEntity`. Keeping that out means this service has no opinion about
 * whose money it is looking at, and the caller cannot accidentally get a club's
 * plan compared against the wrong ledger.
 *
 * Every method takes the org id from the caller, which takes it from the
 * session. There is no cross-org read here at all.
 */
@Injectable()
export class OrgBudgetLinesService {
  constructor(@Inject(DATABASE_CONNECTION) private readonly db: Database) {}

  async listForOrg(orgId: string, mandateYear: string) {
    return this.db
      .select({
        line: orgBudgetLines,
        spendingEntityName: spendingEntities.name,
      })
      .from(orgBudgetLines)
      .leftJoin(spendingEntities, eq(spendingEntities.id, orgBudgetLines.spendingEntityId))
      .where(
        and(
          eq(orgBudgetLines.orgId, orgId),
          eq(orgBudgetLines.mandateYear, mandateYear),
          isNull(orgBudgetLines.deletedAt),
        ),
      )
      .orderBy(asc(orgBudgetLines.direction), asc(orgBudgetLines.label));
  }

  async create(orgId: string, dto: CreateOrgBudgetLineDto): Promise<OrgBudgetLine> {
    await this.assertEntityBelongsTo(dto.spendingEntityId, orgId);
    const [row] = await this.db
      .insert(orgBudgetLines)
      .values({
        orgId,
        mandateYear: dto.mandateYear,
        spendingEntityId: dto.spendingEntityId ?? null,
        direction: dto.direction,
        label: dto.label,
        plannedAmount: dto.plannedAmount.toFixed(2),
        comments: dto.comments ?? null,
      })
      .returning();
    return row;
  }

  async update(id: string, orgId: string, dto: UpdateOrgBudgetLineDto): Promise<OrgBudgetLine> {
    await this.findForOrg(id, orgId);
    if (dto.spendingEntityId !== undefined) {
      await this.assertEntityBelongsTo(dto.spendingEntityId, orgId);
    }
    const [row] = await this.db
      .update(orgBudgetLines)
      .set({
        ...(dto.label !== undefined && { label: dto.label }),
        ...(dto.direction !== undefined && { direction: dto.direction }),
        ...(dto.plannedAmount !== undefined && { plannedAmount: dto.plannedAmount.toFixed(2) }),
        ...(dto.mandateYear !== undefined && { mandateYear: dto.mandateYear }),
        ...(dto.spendingEntityId !== undefined && {
          spendingEntityId: dto.spendingEntityId ?? null,
        }),
        ...(dto.comments !== undefined && { comments: dto.comments || null }),
        updatedAt: new Date(),
      })
      .where(and(eq(orgBudgetLines.id, id), eq(orgBudgetLines.orgId, orgId)))
      .returning();
    return row;
  }

  async archive(id: string, orgId: string): Promise<void> {
    await this.findForOrg(id, orgId);
    await this.db
      .update(orgBudgetLines)
      .set({ deletedAt: new Date(), updatedAt: new Date() })
      .where(and(eq(orgBudgetLines.id, id), eq(orgBudgetLines.orgId, orgId)));
  }

  /**
   * Pair each planned line with what happened against it.
   *
   * Actuals are attributed per (entity, direction), so two planned lines on the
   * same event in the same direction ("Gala: salle", "Gala: traiteur") would
   * each claim the whole realised amount. They are therefore attributed to the
   * FIRST such line only, and the rest read zero rather than double-counting a
   * total that would then not add up. The alternative — splitting pro rata —
   * invents a number the ledger never stated.
   */
  withActuals(
    rows: Awaited<ReturnType<OrgBudgetLinesService["listForOrg"]>>,
    actuals: ActualsByEntity,
  ): OrgBudgetLineWithActual[] {
    const claimed = new Set<string>();
    return rows.map(({ line, spendingEntityName }) => {
      const planned = Number(line.plannedAmount);
      let actual: number | null = null;

      if (line.spendingEntityId) {
        const key = `${line.spendingEntityId}:${line.direction}`;
        actual = claimed.has(key) ? 0 : (actuals.get(line.spendingEntityId)?.[line.direction] ?? 0);
        claimed.add(key);
      }

      return {
        id: line.id,
        label: line.label,
        direction: line.direction,
        plannedAmount: planned.toFixed(2),
        spendingEntityId: line.spendingEntityId,
        spendingEntityName,
        comments: line.comments,
        actualAmount: actual === null ? null : actual.toFixed(2),
        difference: actual === null ? null : (planned - actual).toFixed(2),
      };
    });
  }

  private async findForOrg(id: string, orgId: string): Promise<OrgBudgetLine> {
    const [row] = await this.db
      .select()
      .from(orgBudgetLines)
      .where(
        and(
          eq(orgBudgetLines.id, id),
          eq(orgBudgetLines.orgId, orgId),
          isNull(orgBudgetLines.deletedAt),
        ),
      )
      .limit(1);
    if (!row) throw new NotFoundException(`Ligne de budget ${id} introuvable`);
    return row;
  }

  /**
   * A line may only plan against the org's own spending entities. A 404 rather
   * than a 403, so an organization cannot use this to discover that another
   * org's entity exists.
   */
  private async assertEntityBelongsTo(
    spendingEntityId: string | undefined,
    orgId: string,
  ): Promise<void> {
    if (!spendingEntityId) return;
    const [row] = await this.db
      .select({ id: spendingEntities.id })
      .from(spendingEntities)
      .where(
        and(
          eq(spendingEntities.id, spendingEntityId),
          eq(spendingEntities.parentOrgId, orgId),
          isNull(spendingEntities.deletedAt),
        ),
      )
      .limit(1);
    if (!row) throw new NotFoundException(`Entité de dépense ${spendingEntityId} introuvable`);
  }
}
