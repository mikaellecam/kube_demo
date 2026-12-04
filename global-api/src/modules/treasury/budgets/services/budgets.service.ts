import { BadRequestException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { and, asc, eq, inArray, isNull, sql, type SQL } from "drizzle-orm";
import { DATABASE_CONNECTION, type Database } from "@common/database/database.module";
import { budgetAllocations, type BudgetAllocation } from "../entities/budget-allocation.schema";
import { spendingEntities } from "@modules/organizations/entities/spending-entity.schema";
import { organizations } from "@modules/organizations/entities/organization.schema";
import {
  BudgetQueryDto,
  BudgetWithEntity,
  CreateBudgetDto,
  UpdateBudgetDto,
} from "../dto/budget.dto";

@Injectable()
export class BudgetsService {
  constructor(@Inject(DATABASE_CONNECTION) private readonly db: Database) {}

  async list(query: BudgetQueryDto): Promise<BudgetWithEntity[]> {
    const conditions: SQL[] = [isNull(budgetAllocations.deletedAt)];
    if (query.mandateYear) {
      conditions.push(eq(budgetAllocations.mandateYear, query.mandateYear));
    }
    if (query.spendingEntityId) {
      conditions.push(eq(budgetAllocations.spendingEntityId, query.spendingEntityId));
    }

    const rows = await this.db
      .select({
        id: budgetAllocations.id,
        name: budgetAllocations.name,
        spendingEntityId: budgetAllocations.spendingEntityId,
        allocatedAmount: budgetAllocations.allocatedAmount,
        mandateYear: budgetAllocations.mandateYear,
        comments: budgetAllocations.comments,
        createdAt: budgetAllocations.createdAt,
        updatedAt: budgetAllocations.updatedAt,
        spendingEntityName: spendingEntities.name,
        parentOrgName: organizations.name,
      })
      .from(budgetAllocations)
      .leftJoin(spendingEntities, eq(spendingEntities.id, budgetAllocations.spendingEntityId))
      .leftJoin(organizations, eq(organizations.id, spendingEntities.parentOrgId))
      .where(and(...conditions))
      .orderBy(asc(organizations.name), asc(spendingEntities.name), asc(budgetAllocations.name));

    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      spendingEntityId: r.spendingEntityId,
      allocatedAmount: r.allocatedAmount,
      mandateYear: r.mandateYear,
      comments: r.comments,
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
      spendingEntityName: r.spendingEntityName,
      parentOrgName: r.parentOrgName,
    }));
  }

  /**
   * Allocations belonging to one organization for one mandate year — the org's
   * "subvention". Owned here rather than queried by the caller so the A&C
   * treasury space cannot reach into `budget_allocations` directly (module
   * ownership rule). Entities roll up via `spending_entities.parent_org_id`,
   * so this covers an org's ORG_LINE and every EVENT/AD_HOC line under it.
   */
  async listForOrg(orgId: string, mandateYear: string): Promise<BudgetWithEntity[]> {
    const rows = await this.db
      .select({
        id: budgetAllocations.id,
        name: budgetAllocations.name,
        spendingEntityId: budgetAllocations.spendingEntityId,
        allocatedAmount: budgetAllocations.allocatedAmount,
        mandateYear: budgetAllocations.mandateYear,
        comments: budgetAllocations.comments,
        createdAt: budgetAllocations.createdAt,
        updatedAt: budgetAllocations.updatedAt,
        spendingEntityName: spendingEntities.name,
        parentOrgName: organizations.name,
      })
      .from(budgetAllocations)
      .innerJoin(spendingEntities, eq(spendingEntities.id, budgetAllocations.spendingEntityId))
      .leftJoin(organizations, eq(organizations.id, spendingEntities.parentOrgId))
      .where(
        and(
          isNull(budgetAllocations.deletedAt),
          isNull(spendingEntities.deletedAt),
          eq(spendingEntities.parentOrgId, orgId),
          eq(budgetAllocations.mandateYear, mandateYear),
        ),
      )
      .orderBy(asc(spendingEntities.name), asc(budgetAllocations.name));

    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      spendingEntityId: r.spendingEntityId,
      allocatedAmount: r.allocatedAmount,
      mandateYear: r.mandateYear,
      comments: r.comments,
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
      spendingEntityName: r.spendingEntityName,
      parentOrgName: r.parentOrgName,
    }));
  }

  /**
   * Subvention allocated per org for a mandate, batched — the same perimeter as
   * `listForOrg` (every spending entity the org owns, not just its ORG_LINE), so
   * the BDE's overview and the club's own /ma-tresorerie agree on the number.
   */
  async allocatedByOrgForMandate(
    orgIds: string[],
    mandateYear: string,
  ): Promise<Map<string, string>> {
    const map = new Map<string, string>();
    if (orgIds.length === 0) return map;
    const rows = await this.db
      .select({
        orgId: spendingEntities.parentOrgId,
        total: sql<string>`coalesce(sum(${budgetAllocations.allocatedAmount}), 0)`,
      })
      .from(budgetAllocations)
      .innerJoin(spendingEntities, eq(spendingEntities.id, budgetAllocations.spendingEntityId))
      .where(
        and(
          isNull(budgetAllocations.deletedAt),
          isNull(spendingEntities.deletedAt),
          inArray(spendingEntities.parentOrgId, orgIds),
          eq(budgetAllocations.mandateYear, mandateYear),
        ),
      )
      .groupBy(spendingEntities.parentOrgId);
    for (const row of rows) map.set(row.orgId, Number(row.total).toFixed(2));
    return map;
  }

  async findById(id: string): Promise<BudgetAllocation> {
    const [row] = await this.db
      .select()
      .from(budgetAllocations)
      .where(and(eq(budgetAllocations.id, id), isNull(budgetAllocations.deletedAt)))
      .limit(1);
    if (!row) throw new NotFoundException(`Budget ${id} not found`);
    return row;
  }

  async create(dto: CreateBudgetDto): Promise<BudgetAllocation> {
    await this.assertSpendingEntityExists(dto.spendingEntityId);
    try {
      const [row] = await this.db
        .insert(budgetAllocations)
        .values({
          name: dto.name,
          spendingEntityId: dto.spendingEntityId,
          allocatedAmount: dto.allocatedAmount.toFixed(2),
          mandateYear: dto.mandateYear,
          comments: dto.comments ?? null,
        })
        .returning();
      return row;
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw new BadRequestException(
          "Cette entité a déjà un budget pour ce mandat. Modifiez-le plutôt.",
        );
      }
      throw err;
    }
  }

  async update(id: string, dto: UpdateBudgetDto): Promise<BudgetAllocation> {
    await this.findById(id);
    if (dto.spendingEntityId !== undefined) {
      await this.assertSpendingEntityExists(dto.spendingEntityId);
    }
    try {
      const [row] = await this.db
        .update(budgetAllocations)
        .set({
          ...(dto.name !== undefined && { name: dto.name }),
          ...(dto.spendingEntityId !== undefined && {
            spendingEntityId: dto.spendingEntityId,
          }),
          ...(dto.allocatedAmount !== undefined && {
            allocatedAmount: dto.allocatedAmount.toFixed(2),
          }),
          ...(dto.mandateYear !== undefined && { mandateYear: dto.mandateYear }),
          ...(dto.comments !== undefined && { comments: dto.comments || null }),
          updatedAt: new Date(),
        })
        .where(and(eq(budgetAllocations.id, id), isNull(budgetAllocations.deletedAt)))
        .returning();
      return row;
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw new BadRequestException("Cette entité a déjà un budget pour ce mandat.");
      }
      throw err;
    }
  }

  async archive(id: string): Promise<BudgetAllocation> {
    await this.findById(id);
    const [row] = await this.db
      .update(budgetAllocations)
      .set({ deletedAt: new Date(), updatedAt: new Date() })
      .where(eq(budgetAllocations.id, id))
      .returning();
    return row;
  }

  /** List distinct mandate years used so far. */
  async listMandateYears(): Promise<string[]> {
    const rows = await this.db
      .selectDistinct({ year: budgetAllocations.mandateYear })
      .from(budgetAllocations)
      .where(isNull(budgetAllocations.deletedAt));
    return rows
      .map((r) => r.year)
      .sort()
      .reverse();
  }

  private async assertSpendingEntityExists(spendingEntityId: string) {
    const [row] = await this.db
      .select({ id: spendingEntities.id })
      .from(spendingEntities)
      .where(and(eq(spendingEntities.id, spendingEntityId), isNull(spendingEntities.deletedAt)))
      .limit(1);
    if (!row) {
      throw new BadRequestException(`Spending entity ${spendingEntityId} not found`);
    }
  }
}

function isUniqueViolation(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code: string }).code === "23505"
  );
}
