import { BadRequestException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { and, asc, eq, ilike, inArray, isNotNull, isNull, sql, type SQL } from "drizzle-orm";
import { DATABASE_CONNECTION, type Database } from "@common/database/database.module";
import { spendingEntities, type SpendingEntity } from "../entities/spending-entity.schema";
import { organizations } from "../entities/organization.schema";
import { bdePoles } from "@modules/bde/entities/bde-pole.schema";
import { transactions } from "@modules/treasury/transactions/entities/transaction.schema";
import { budgetAllocations } from "@modules/treasury/budgets/entities/budget-allocation.schema";
import { AuditService } from "@common/audit/audit.service";
import {
  CreateSpendingEntityDto,
  SpendingEntityKind,
  SpendingEntityQueryDto,
  UpdateSpendingEntityDto,
} from "../dto/spending-entity.dto";
import type { PaginatedResult } from "@common/dto/pagination.dto";

export interface SpendingEntityWithParent extends SpendingEntity {
  parentOrgName: string;
  bdePoleName: string | null;
}

@Injectable()
export class SpendingEntitiesService {
  constructor(
    @Inject(DATABASE_CONNECTION) private readonly db: Database,
    private readonly audit: AuditService,
  ) {}

  /**
   * `parentOrgIds` is the multi-org form of `parentOrgId`, and it is
   * deliberately NOT on SpendingEntityQueryDto: the whitelist ValidationPipe
   * strips unknown query keys, so a client cannot smuggle it into
   * GET /api/spending-entities and widen past the acting-org clamp the
   * controller applies. Callers inside the API pass it explicitly.
   */
  async list(
    query: SpendingEntityQueryDto & { parentOrgIds?: string[] },
  ): Promise<PaginatedResult<SpendingEntityWithParent>> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 50;
    const conditions: SQL[] = [isNull(spendingEntities.deletedAt)];
    if (query.kind) conditions.push(eq(spendingEntities.kind, query.kind));
    if (query.parentOrgId) conditions.push(eq(spendingEntities.parentOrgId, query.parentOrgId));
    if (query.parentOrgIds) {
      conditions.push(inArray(spendingEntities.parentOrgId, query.parentOrgIds));
    }
    if (query.bdePoleId) conditions.push(eq(spendingEntities.bdePoleId, query.bdePoleId));
    if (query.search) conditions.push(ilike(spendingEntities.name, `%${query.search}%`));
    const where = and(...conditions);

    const [rows, totalRows] = await Promise.all([
      this.db
        .select({
          id: spendingEntities.id,
          name: spendingEntities.name,
          kind: spendingEntities.kind,
          parentOrgId: spendingEntities.parentOrgId,
          bdePoleId: spendingEntities.bdePoleId,
          createdAt: spendingEntities.createdAt,
          updatedAt: spendingEntities.updatedAt,
          deletedAt: spendingEntities.deletedAt,
          parentOrgName: organizations.name,
          bdePoleName: bdePoles.name,
        })
        .from(spendingEntities)
        .innerJoin(organizations, eq(spendingEntities.parentOrgId, organizations.id))
        .leftJoin(bdePoles, eq(spendingEntities.bdePoleId, bdePoles.id))
        .where(where)
        .orderBy(asc(organizations.name), asc(spendingEntities.name))
        .limit(limit)
        .offset((page - 1) * limit),
      this.db
        .select({ count: sql<number>`count(*)::int` })
        .from(spendingEntities)
        .where(where),
    ]);

    const total = totalRows[0]?.count ?? 0;
    return {
      data: rows,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit) || 1,
    };
  }

  async findById(id: string): Promise<SpendingEntity> {
    const [row] = await this.db
      .select()
      .from(spendingEntities)
      .where(and(eq(spendingEntities.id, id), isNull(spendingEntities.deletedAt)))
      .limit(1);
    if (!row) throw new NotFoundException(`Spending entity ${id} not found`);
    return row;
  }

  /**
   * Resolve the ORG_LINE spending entity for a given organization. Used by
   * NDF auto-transaction creation: an NDF is `submitted_for_org_id`, the
   * resulting EXPENSE transaction ends up on the org's ORG_LINE entity.
   */
  async findOrgLineForOrg(orgId: string): Promise<SpendingEntity | null> {
    const [row] = await this.db
      .select()
      .from(spendingEntities)
      .where(
        and(
          eq(spendingEntities.parentOrgId, orgId),
          eq(spendingEntities.kind, "ORG_LINE"),
          isNull(spendingEntities.deletedAt),
        ),
      )
      .orderBy(asc(spendingEntities.createdAt))
      .limit(1);
    return row ?? null;
  }

  private async assertOrgExists(orgId: string): Promise<{ type: string }> {
    const [row] = await this.db
      .select({ id: organizations.id, type: organizations.type })
      .from(organizations)
      .where(and(eq(organizations.id, orgId), isNull(organizations.deletedAt)))
      .limit(1);
    if (!row) {
      throw new BadRequestException(`Organization ${orgId} not found`);
    }
    return { type: row.type };
  }

  /**
   * An organization may only edit its OWN lines. A 404, not a 403: it has no
   * business learning that another org's line exists.
   */
  private assertOwnedBy(entity: SpendingEntity, restrictToOrg: string | undefined): void {
    if (!restrictToOrg) return;
    if (entity.parentOrgId !== restrictToOrg) {
      throw new NotFoundException(`Spending entity ${entity.id} not found`);
    }
  }

  private async assertPoleExists(poleId: string) {
    const [row] = await this.db
      .select({ id: bdePoles.id })
      .from(bdePoles)
      .where(and(eq(bdePoles.id, poleId), isNull(bdePoles.deletedAt)))
      .limit(1);
    if (!row) {
      throw new BadRequestException(`BDE pôle ${poleId} not found`);
    }
  }

  async create(dto: CreateSpendingEntityDto): Promise<SpendingEntity> {
    if (dto.kind === SpendingEntityKind.ORG_LINE) {
      throw new BadRequestException(
        "ORG_LINE entities are system-managed and cannot be created manually. " +
          "They are created automatically when an organization or BDE pôle is added.",
      );
    }
    const parent = await this.assertOrgExists(dto.parentOrgId);
    if (dto.bdePoleId) {
      if (parent.type !== "UMBRELLA") {
        throw new BadRequestException(
          "bdePoleId can only be set when parentOrgId is the UMBRELLA organization",
        );
      }
      await this.assertPoleExists(dto.bdePoleId);
    }
    try {
      const [row] = await this.db
        .insert(spendingEntities)
        .values({
          name: dto.name,
          kind: dto.kind,
          parentOrgId: dto.parentOrgId,
          bdePoleId: dto.bdePoleId ?? null,
        })
        .returning();
      return row;
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw new BadRequestException(
          `A spending entity named "${dto.name}" already exists for this organization`,
        );
      }
      throw err;
    }
  }

  /**
   * @param opts.restrictToOrg refuse anything that is not this org's own private
   * line. Both this and `archive` took a bare id, so without it an organization
   * editing its own lines could rename one of the BDE's.
   */
  async update(
    id: string,
    dto: UpdateSpendingEntityDto,
    opts: { restrictToOrg?: string } = {},
  ): Promise<SpendingEntity> {
    const existing = await this.findById(id);
    this.assertOwnedBy(existing, opts.restrictToOrg);
    if (existing.kind === "ORG_LINE") {
      throw new BadRequestException(
        "ORG_LINE entities are system-managed and cannot be edited. " +
          "Edit the underlying organization or pôle instead.",
      );
    }
    if (dto.kind === SpendingEntityKind.ORG_LINE) {
      throw new BadRequestException("An entity cannot be promoted to ORG_LINE manually");
    }
    const effectiveParentOrgId = dto.parentOrgId ?? existing.parentOrgId;
    const parent = await this.assertOrgExists(effectiveParentOrgId);
    if (dto.bdePoleId !== undefined && dto.bdePoleId !== null) {
      if (parent.type !== "UMBRELLA") {
        throw new BadRequestException(
          "bdePoleId can only be set when parentOrgId is the UMBRELLA organization",
        );
      }
      await this.assertPoleExists(dto.bdePoleId);
    }
    try {
      const [row] = await this.db
        .update(spendingEntities)
        .set({
          ...(dto.name !== undefined && { name: dto.name }),
          ...(dto.kind !== undefined && { kind: dto.kind }),
          ...(dto.parentOrgId !== undefined && { parentOrgId: dto.parentOrgId }),
          ...(dto.bdePoleId !== undefined && { bdePoleId: dto.bdePoleId }),
          updatedAt: new Date(),
        })
        .where(and(eq(spendingEntities.id, id), isNull(spendingEntities.deletedAt)))
        .returning();
      return row;
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw new BadRequestException(
          `A spending entity with that name already exists for this organization`,
        );
      }
      throw err;
    }
  }

  async archive(id: string, opts: { restrictToOrg?: string } = {}): Promise<SpendingEntity> {
    const existing = await this.findById(id);
    this.assertOwnedBy(existing, opts.restrictToOrg);
    if (existing.kind === "ORG_LINE") {
      throw new BadRequestException(
        "ORG_LINE entities cannot be archived independently. They are removed when " +
          "the underlying organization or pôle is archived.",
      );
    }
    const [row] = await this.db
      .update(spendingEntities)
      .set({
        deletedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(spendingEntities.id, id))
      .returning();
    return row;
  }

  /**
   * Hard-delete a spending entity (any kind, including ORG_LINE — for orphan
   * cleanup). Strict FK check: refuses if any transaction or budget still
   * references this entity. The FKs are `ON DELETE SET NULL`,
   * so a hard delete without this check would silently orphan historical
   * analytics data (a transaction would lose its spending-entity grouping
   * forever). The FK check is what makes this safe — there is no soft
   * fallback.
   *
   * Note for ORG_LINE: deleting an ORG_LINE while its parent org/pôle is
   * still active leaves the org with no auto entity. Re-archiving the org
   * does NOT recreate it (the unique partial index would skip the insert).
   * The standard recovery is to archive then restore the org — the cascade
   * helpers will only re-link an existing soft-deleted entity, so for full
   * regeneration the operator may need to insert manually via the API or DB.
   */
  async permanentDelete(id: string, userId: string): Promise<void> {
    const [existing] = await this.db
      .select({
        id: spendingEntities.id,
        kind: spendingEntities.kind,
        name: spendingEntities.name,
      })
      .from(spendingEntities)
      .where(eq(spendingEntities.id, id))
      .limit(1);
    if (!existing) throw new NotFoundException(`Spending entity ${id} not found`);

    const [tx] = await this.db
      .select({ count: sql<number>`count(*)::int` })
      .from(transactions)
      .where(eq(transactions.spendingEntityId, id));
    if ((tx?.count ?? 0) > 0) {
      throw new BadRequestException(
        "Impossible : des transactions référencent cette entité. Ré-attribuez-les ou supprimez-les avant de supprimer définitivement.",
      );
    }

    const [bd] = await this.db
      .select({ count: sql<number>`count(*)::int` })
      .from(budgetAllocations)
      .where(eq(budgetAllocations.spendingEntityId, id));
    if ((bd?.count ?? 0) > 0) {
      throw new BadRequestException(
        "Impossible : des budgets référencent cette entité. Supprimez-les avant de supprimer définitivement.",
      );
    }

    await this.db.delete(spendingEntities).where(eq(spendingEntities.id, id));
    await this.audit.record({
      userId,
      entityType: "spending_entity",
      entityId: id,
      action: "DELETE",
      changes: { reason: "permanent delete", name: existing.name },
    });
  }

  /**
   * Internal helper — auto-create the ORG_LINE entity for a new organization.
   * Called from `OrganizationsService.create/bulkCreate`. NOT exposed via the
   * public controller. Idempotent: the unique index swallows duplicates. The
   * insert is audited under `spending_entity / CREATE` when a new row lands.
   */
  async createOrgLineForOrg(orgId: string, name: string, userId: string): Promise<void> {
    const inserted = await this.db
      .insert(spendingEntities)
      .values({ name, kind: "ORG_LINE", parentOrgId: orgId })
      .onConflictDoNothing()
      .returning({ id: spendingEntities.id });
    if (inserted.length === 0) return;
    await this.audit.record({
      userId,
      entityType: "spending_entity",
      entityId: inserted[0].id,
      action: "CREATE",
      changes: { kind: "ORG_LINE", parentOrgId: orgId, name, reason: "auto-created with org" },
    });
  }

  /**
   * Internal helper — create (or reuse) the EVENT spending entity for an
   * approved event, so its spend rolls up in the Bilan. Called from
   * `EventsService.approve`. Best-effort: returns the entity id, or null if it
   * can't create one (the event still works without a treasury link).
   *
   * Idempotent via the unique (parent_org_id, name) index. On a name collision
   * (e.g. the org already has a line with that exact title) it retries with the
   * title disambiguated by a short id suffix, then gives up rather than linking
   * to the wrong (possibly ORG_LINE) row.
   */
  async createEventEntity(
    orgId: string,
    title: string,
    bdePoleId: string | null,
    userId: string,
    eventId: string,
  ): Promise<string | null> {
    const candidates = [title, `${title} (${eventId.slice(0, 8)})`];
    for (const name of candidates) {
      const inserted = await this.db
        .insert(spendingEntities)
        .values({ name, kind: "EVENT", parentOrgId: orgId, bdePoleId: bdePoleId ?? null })
        .onConflictDoNothing()
        .returning({ id: spendingEntities.id });
      if (inserted.length > 0) {
        await this.audit.record({
          userId,
          entityType: "spending_entity",
          entityId: inserted[0].id,
          action: "CREATE",
          changes: {
            kind: "EVENT",
            parentOrgId: orgId,
            bdePoleId,
            name,
            reason: "auto-created with event",
          },
        });
        return inserted[0].id;
      }
    }
    return null;
  }

  /**
   * Internal helper — auto-create the ORG_LINE entity for a new BDE pôle.
   * Resolves the UMBRELLA org id, then inserts a row named "Pôle <name>" with
   * `bde_pole_id = poleId`. Idempotent. Called from `BdePolesService.create`.
   * Bureau pôles should be filtered out by the caller (they don't get an
   * entity — their spend is the BDE's own).
   */
  async createOrgLineForPole(poleId: string, poleName: string, userId: string): Promise<void> {
    const [umbrella] = await this.db
      .select({ id: organizations.id })
      .from(organizations)
      .where(and(eq(organizations.type, "UMBRELLA"), isNull(organizations.deletedAt)))
      .limit(1);
    if (!umbrella) return;
    const inserted = await this.db
      .insert(spendingEntities)
      .values({
        name: `Pôle ${poleName}`,
        kind: "ORG_LINE",
        parentOrgId: umbrella.id,
        bdePoleId: poleId,
      })
      .onConflictDoNothing()
      .returning({ id: spendingEntities.id });
    if (inserted.length === 0) return;
    await this.audit.record({
      userId,
      entityType: "spending_entity",
      entityId: inserted[0].id,
      action: "CREATE",
      changes: {
        kind: "ORG_LINE",
        parentOrgId: umbrella.id,
        bdePoleId: poleId,
        name: `Pôle ${poleName}`,
        reason: "auto-created with BDE pôle",
      },
    });
  }

  /**
   * Internal helper — cascade soft-delete an org's ORG_LINE entity when the
   * org itself is archived. Only matches direct org entries (kind=ORG_LINE,
   * parent=orgId, bde_pole_id IS NULL) so we never touch pôle entries.
   * Audited under `spending_entity / DELETE`.
   */
  async archiveOrgLineForOrg(orgId: string, userId: string): Promise<void> {
    const updated = await this.db
      .update(spendingEntities)
      .set({ deletedAt: new Date(), updatedAt: new Date() })
      .where(
        and(
          eq(spendingEntities.parentOrgId, orgId),
          isNull(spendingEntities.bdePoleId),
          eq(spendingEntities.kind, "ORG_LINE"),
          isNull(spendingEntities.deletedAt),
        ),
      )
      .returning({ id: spendingEntities.id });
    for (const row of updated) {
      await this.audit.record({
        userId,
        entityType: "spending_entity",
        entityId: row.id,
        action: "DELETE",
        changes: { reason: "cascade from organization archive" },
      });
    }
  }

  /** Internal helper — undo `archiveOrgLineForOrg` on org restore. */
  async restoreOrgLineForOrg(orgId: string, userId: string): Promise<void> {
    const updated = await this.db
      .update(spendingEntities)
      .set({ deletedAt: null, updatedAt: new Date() })
      .where(
        and(
          eq(spendingEntities.parentOrgId, orgId),
          isNull(spendingEntities.bdePoleId),
          eq(spendingEntities.kind, "ORG_LINE"),
          isNotNull(spendingEntities.deletedAt),
        ),
      )
      .returning({ id: spendingEntities.id });
    for (const row of updated) {
      await this.audit.record({
        userId,
        entityType: "spending_entity",
        entityId: row.id,
        action: "UPDATE",
        changes: { reason: "cascade from organization restore", deletedAt: null },
      });
    }
  }

  /** Internal helper — cascade soft-delete a pôle's ORG_LINE on pôle archive. */
  async archiveOrgLineForPole(poleId: string, userId: string): Promise<void> {
    const updated = await this.db
      .update(spendingEntities)
      .set({ deletedAt: new Date(), updatedAt: new Date() })
      .where(
        and(
          eq(spendingEntities.bdePoleId, poleId),
          eq(spendingEntities.kind, "ORG_LINE"),
          isNull(spendingEntities.deletedAt),
        ),
      )
      .returning({ id: spendingEntities.id });
    for (const row of updated) {
      await this.audit.record({
        userId,
        entityType: "spending_entity",
        entityId: row.id,
        action: "DELETE",
        changes: { reason: "cascade from BDE pôle archive" },
      });
    }
  }

  /** Internal helper — undo `archiveOrgLineForPole` on pôle restore. */
  async restoreOrgLineForPole(poleId: string, userId: string): Promise<void> {
    const updated = await this.db
      .update(spendingEntities)
      .set({ deletedAt: null, updatedAt: new Date() })
      .where(
        and(
          eq(spendingEntities.bdePoleId, poleId),
          eq(spendingEntities.kind, "ORG_LINE"),
          isNotNull(spendingEntities.deletedAt),
        ),
      )
      .returning({ id: spendingEntities.id });
    for (const row of updated) {
      await this.audit.record({
        userId,
        entityType: "spending_entity",
        entityId: row.id,
        action: "UPDATE",
        changes: { reason: "cascade from BDE pôle restore", deletedAt: null },
      });
    }
  }

  /**
   * Internal helper — hard-delete every entity attached to an org. Called by
   * `OrganizationsService.permanentDelete`. Refuses if any of the matched
   * entities is still referenced by an active transaction or budget (which
   * would NULL their FK via ON DELETE SET NULL and lose historical grouping).
   * Audits each successful row as `spending_entity / DELETE`.
   */
  async permanentDeleteForOrg(orgId: string, userId: string): Promise<void> {
    const entities = await this.db
      .select({ id: spendingEntities.id })
      .from(spendingEntities)
      .where(eq(spendingEntities.parentOrgId, orgId));
    if (entities.length === 0) return;

    const ids = entities.map((e) => e.id);

    const [tx] = await this.db
      .select({ count: sql<number>`count(*)::int` })
      .from(transactions)
      .where(inArray(transactions.spendingEntityId, ids));
    if ((tx?.count ?? 0) > 0) {
      throw new BadRequestException(
        "Impossible : des transactions référencent cette organisation. Archivez-les ou ré-attribuez-les avant de supprimer définitivement.",
      );
    }

    const [bd] = await this.db
      .select({ count: sql<number>`count(*)::int` })
      .from(budgetAllocations)
      .where(inArray(budgetAllocations.spendingEntityId, ids));
    if ((bd?.count ?? 0) > 0) {
      throw new BadRequestException(
        "Impossible : des budgets référencent cette organisation. Supprimez-les avant de supprimer définitivement.",
      );
    }

    await this.db.delete(spendingEntities).where(inArray(spendingEntities.id, ids));
    for (const id of ids) {
      await this.audit.record({
        userId,
        entityType: "spending_entity",
        entityId: id,
        action: "DELETE",
        changes: { reason: "permanent delete cascaded from organization" },
      });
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
