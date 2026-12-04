import { Inject, Injectable, NotFoundException } from "@nestjs/common";
import { and, asc, desc, eq, isNotNull, isNull } from "drizzle-orm";
import { DATABASE_CONNECTION, type Database } from "@common/database/database.module";
import { GrantLevel, userHasGrant, type AuthenticatedUser } from "@common/auth/types";
import { AuditService, type AuditAction } from "@common/audit/audit.service";
import { OrganizationsService } from "@modules/organizations/services/organizations.service";
import { BilanService } from "@modules/treasury/reports/services/bilan.service";
import { bdeScope } from "@modules/treasury/scope";
import { events } from "../entities/event.schema";
import {
  eventProjectBudgetLines,
  type EventProjectBudgetLine,
} from "../entities/event-project-budget.schema";
import { CreateBudgetLineDto, UpdateBudgetLineDto } from "../dto/event-project-budget.dto";
import { EventProjectsService } from "./event-projects.service";
import { money } from "./event-vendor-deals.service";
import { BUDGET_ENTITY, fieldChanges } from "./project-activity";

export type BudgetLineView = Omit<EventProjectBudgetLine, "deletedAt" | "createdBy">;

export interface BudgetTotals {
  income: string;
  expense: string;
  net: string;
}

/** One app event's spending entity, as the treasury's Bilan books it. */
export interface BudgetActualEntity extends BudgetTotals {
  spendingEntityId: string;
  name: string;
}

export interface ProjectBudget {
  lines: BudgetLineView[];
  planned: BudgetTotals;
  /**
   * What the ledger booked on the spending entities of the project's app
   * events. Null unless the caller holds treasury READ: the plan is the BDE's,
   * the books are the treasury's to show.
   */
  actuals: { totals: BudgetTotals; entities: BudgetActualEntity[] } | null;
}

/**
 * Owns `event_project_budget_lines` (GENERAL-172): the planned budget of an
 * event project, read and written by every BDE member. The actual figures are
 * never stored: they are read from `BilanService`, never written, so nothing
 * here can touch the ledger.
 */
@Injectable()
export class EventProjectBudgetService {
  constructor(
    @Inject(DATABASE_CONNECTION) private readonly db: Database,
    private readonly projects: EventProjectsService,
    private readonly bilan: BilanService,
    private readonly orgs: OrganizationsService,
    private readonly audit: AuditService,
  ) {}

  async summary(projectId: string, user: AuthenticatedUser): Promise<ProjectBudget> {
    await this.projects.requireProject(projectId);
    const lines = await this.db
      .select()
      .from(eventProjectBudgetLines)
      .where(
        and(
          eq(eventProjectBudgetLines.projectId, projectId),
          isNull(eventProjectBudgetLines.deletedAt),
        ),
      )
      .orderBy(asc(eventProjectBudgetLines.sortOrder), asc(eventProjectBudgetLines.createdAt));
    return {
      lines: lines.map(view),
      planned: plannedTotals(lines),
      actuals: userHasGrant(user, "treasury", GrantLevel.READ)
        ? await this.actuals(projectId)
        : null,
    };
  }

  async create(
    projectId: string,
    dto: CreateBudgetLineDto,
    user: AuthenticatedUser,
  ): Promise<BudgetLineView> {
    await this.projects.requireProject(projectId);
    const [row] = await this.db
      .insert(eventProjectBudgetLines)
      .values({
        projectId,
        label: dto.label.trim(),
        category: dto.category?.trim() || null,
        direction: dto.direction,
        amount: money(dto.amount)!,
        notes: dto.notes?.trim() || null,
        sortOrder: dto.sortOrder ?? 0,
        createdBy: user.sub,
      })
      .returning();
    await this.record(user, row.id, "CREATE", { title: row.label });
    return view(row);
  }

  async update(
    projectId: string,
    lineId: string,
    dto: UpdateBudgetLineDto,
    user: AuthenticatedUser,
  ): Promise<BudgetLineView> {
    const existing = await this.requireLine(projectId, lineId);
    const patch: Partial<typeof eventProjectBudgetLines.$inferInsert> = { updatedAt: new Date() };
    if (dto.label !== undefined) patch.label = dto.label.trim();
    if (dto.category !== undefined) patch.category = dto.category?.trim() || null;
    if (dto.direction !== undefined) patch.direction = dto.direction;
    if (dto.amount !== undefined) patch.amount = money(dto.amount)!;
    if (dto.notes !== undefined) patch.notes = dto.notes?.trim() || null;
    if (dto.sortOrder !== undefined) patch.sortOrder = dto.sortOrder;
    const changes: Record<string, unknown> = fieldChanges(existing, patch, [
      "label",
      "category",
      "direction",
      "amount",
    ]);
    if (patch.notes !== undefined && patch.notes !== existing.notes)
      changes.notes = { changed: true };
    const [row] = await this.db
      .update(eventProjectBudgetLines)
      .set(patch)
      .where(eq(eventProjectBudgetLines.id, lineId))
      .returning();
    if (Object.keys(changes).length > 0) await this.record(user, lineId, "UPDATE", changes);
    return view(row);
  }

  async remove(projectId: string, lineId: string, user: AuthenticatedUser): Promise<void> {
    const line = await this.requireLine(projectId, lineId);
    await this.db
      .update(eventProjectBudgetLines)
      .set({ deletedAt: new Date(), updatedAt: new Date() })
      .where(eq(eventProjectBudgetLines.id, lineId));
    await this.record(user, lineId, "DELETE", { title: line.label });
  }

  async trash(projectId: string): Promise<{ id: string; title: string; deletedAt: Date | null }[]> {
    await this.projects.requireProject(projectId);
    return this.db
      .select({
        id: eventProjectBudgetLines.id,
        title: eventProjectBudgetLines.label,
        deletedAt: eventProjectBudgetLines.deletedAt,
      })
      .from(eventProjectBudgetLines)
      .where(
        and(
          eq(eventProjectBudgetLines.projectId, projectId),
          isNotNull(eventProjectBudgetLines.deletedAt),
        ),
      )
      .orderBy(desc(eventProjectBudgetLines.deletedAt))
      .limit(200);
  }

  async restore(
    projectId: string,
    lineId: string,
    user: AuthenticatedUser,
  ): Promise<BudgetLineView> {
    await this.requireLine(projectId, lineId, { deleted: true });
    const [row] = await this.db
      .update(eventProjectBudgetLines)
      .set({ deletedAt: null, updatedAt: new Date() })
      .where(eq(eventProjectBudgetLines.id, lineId))
      .returning();
    await this.record(user, lineId, "UPDATE", { restored: true });
    return view(row);
  }

  // ── internals ─────────────────────────────────────────────────────────────

  /**
   * The BDE's Bilan, all time, narrowed to the spending entities of the
   * project's app events (one per event, created on approval). An event not
   * yet approved has none and books nothing.
   */
  private async actuals(projectId: string): Promise<NonNullable<ProjectBudget["actuals"]>> {
    const linked = await this.db
      .select({ spendingEntityId: events.spendingEntityId })
      .from(events)
      .where(and(eq(events.projectId, projectId), isNotNull(events.spendingEntityId)));
    const ids = new Set(linked.map((e) => e.spendingEntityId));
    if (ids.size === 0) return { totals: sumTotals([]), entities: [] };
    const bilan = await this.bilan.compute({}, bdeScope(await this.orgs.umbrellaOrgId()));
    const entities = bilan.groups
      .flatMap((g) => g.entities)
      .filter((e) => e.spendingEntityId !== null && ids.has(e.spendingEntityId))
      .map((e) => ({
        spendingEntityId: e.spendingEntityId!,
        name: e.entityName,
        income: e.income,
        expense: e.expense,
        net: e.net,
      }));
    return { totals: sumTotals(entities), entities };
  }

  private async requireLine(
    projectId: string,
    lineId: string,
    opts: { deleted?: boolean } = {},
  ): Promise<EventProjectBudgetLine> {
    const [row] = await this.db
      .select()
      .from(eventProjectBudgetLines)
      .where(
        and(
          eq(eventProjectBudgetLines.id, lineId),
          eq(eventProjectBudgetLines.projectId, projectId),
          opts.deleted
            ? isNotNull(eventProjectBudgetLines.deletedAt)
            : isNull(eventProjectBudgetLines.deletedAt),
        ),
      )
      .limit(1);
    if (!row) throw new NotFoundException("Ligne de budget introuvable.");
    return row;
  }

  private async record(
    user: AuthenticatedUser,
    lineId: string,
    action: AuditAction,
    changes: Record<string, unknown>,
  ): Promise<void> {
    await this.audit.record({
      userId: user.sub,
      entityType: BUDGET_ENTITY,
      entityId: lineId,
      action,
      changes,
    });
  }
}

/** Sums in cents: adding the DECIMAL strings as floats drifts by a cent. */
const cents = (amount: string): number => Math.round(Number(amount) * 100);
const euros = (c: number): string => (c / 100).toFixed(2);

export function plannedTotals(
  lines: Pick<EventProjectBudgetLine, "direction" | "amount">[],
): BudgetTotals {
  let income = 0;
  let expense = 0;
  for (const l of lines) {
    if (l.direction === "INCOME") income += cents(l.amount);
    else expense += cents(l.amount);
  }
  return { income: euros(income), expense: euros(expense), net: euros(income - expense) };
}

export function sumTotals(rows: Pick<BudgetTotals, "income" | "expense">[]): BudgetTotals {
  const income = rows.reduce((s, r) => s + cents(r.income), 0);
  const expense = rows.reduce((s, r) => s + cents(r.expense), 0);
  return { income: euros(income), expense: euros(expense), net: euros(income - expense) };
}

function view(line: EventProjectBudgetLine): BudgetLineView {
  const { deletedAt: _d, createdBy: _c, ...rest } = line;
  return rest;
}
