import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { and, asc, desc, eq, isNotNull, isNull } from "drizzle-orm";
import { DATABASE_CONNECTION, type Database } from "@common/database/database.module";
import type { AuthenticatedUser } from "@common/auth/types";
import { AuditService, type AuditAction } from "@common/audit/audit.service";
import { eventProjects } from "../entities/event-project.schema";
import {
  eventProjectVendorDeals,
  eventVendors,
  type EventProjectVendorDeal,
  type EventVendor,
} from "../entities/event-vendor.schema";
import { CreateVendorDealDto, UpdateVendorDealDto } from "../dto/event-vendor.dto";
import { EventProjectsService } from "./event-projects.service";
import { EventProjectDocumentsService } from "./event-project-documents.service";
import { EventVendorsService } from "./event-vendors.service";
import { EventProjectTasksService, type DealDeadline } from "./event-project-tasks.service";
import { DEAL_ENTITY, fieldChanges } from "./project-activity";

export interface VendorDealView extends Omit<EventProjectVendorDeal, "deletedAt" | "createdBy"> {
  vendor: Pick<
    EventVendor,
    "id" | "name" | "category" | "contactName" | "email" | "phone" | "website"
  >;
  /** Its deadlines on the project board (GENERAL-177); always empty on a restricted deal. */
  deadlines: Omit<DealDeadline, "vendorDealId">[];
}

/** A vendor's past and current deals, for the directory: one line per project. */
export interface VendorHistoryLine {
  dealId: string;
  projectId: string;
  projectTitle: string;
  projectStartsAt: Date | null;
  status: EventProjectVendorDeal["status"];
  service: string | null;
  amount: string | null;
}

/**
 * Owns `event_project_vendor_deals` (GENERAL-171): a vendor engaged on one
 * project. Amounts are informational, nothing reaches the ledger. A
 * `restricted` deal exists only for the bureau and that project's responsables:
 * for anyone else it is a 404 on every route, and it never appears in a list,
 * the corbeille, the directory's history or the activity feed.
 */
@Injectable()
export class EventVendorDealsService {
  constructor(
    @Inject(DATABASE_CONNECTION) private readonly db: Database,
    private readonly projects: EventProjectsService,
    private readonly vendors: EventVendorsService,
    private readonly documents: EventProjectDocumentsService,
    private readonly tasks: EventProjectTasksService,
    private readonly audit: AuditService,
  ) {}

  async list(
    projectId: string,
    user: AuthenticatedUser,
  ): Promise<{ canSeeRestricted: boolean; deals: VendorDealView[] }> {
    await this.projects.requireProject(projectId);
    const canSeeRestricted = await this.projects.canSeeRestricted(user, projectId);
    const rows = await this.db
      .select({ deal: eventProjectVendorDeals, vendor: eventVendors })
      .from(eventProjectVendorDeals)
      .innerJoin(eventVendors, eq(eventVendors.id, eventProjectVendorDeals.vendorId))
      .where(
        and(
          eq(eventProjectVendorDeals.projectId, projectId),
          isNull(eventProjectVendorDeals.deletedAt),
          canSeeRestricted ? undefined : eq(eventProjectVendorDeals.restricted, false),
        ),
      )
      .orderBy(asc(eventVendors.name));
    const deadlines = await this.tasks.deadlinesOf(rows.map((r) => r.deal.id));
    return {
      canSeeRestricted,
      deals: rows.map(({ deal, vendor }) => view(deal, vendor, deadlines)),
    };
  }

  async create(
    projectId: string,
    dto: CreateVendorDealDto,
    user: AuthenticatedUser,
  ): Promise<VendorDealView> {
    await this.projects.requireProject(projectId);
    if (dto.restricted) await this.assertMayRestrict(user, projectId);
    const vendor = await this.vendors.require(dto.vendorId);
    if (dto.documentId) await this.documents.assertVisible(projectId, dto.documentId, user);
    const [row] = await this.db
      .insert(eventProjectVendorDeals)
      .values({
        projectId,
        vendorId: vendor.id,
        service: dto.service?.trim() || null,
        status: dto.status ?? "QUOTE_REQUESTED",
        amount: money(dto.amount),
        deposit: money(dto.deposit),
        documentId: dto.documentId ?? null,
        notes: dto.notes?.trim() || null,
        restricted: dto.restricted ?? false,
        createdBy: user.sub,
      })
      .returning({ id: eventProjectVendorDeals.id });
    await this.record(user, row.id, "CREATE", { title: vendor.name });
    return this.findOne(projectId, row.id, user);
  }

  async update(
    projectId: string,
    dealId: string,
    dto: UpdateVendorDealDto,
    user: AuthenticatedUser,
  ): Promise<VendorDealView> {
    const existing = await this.requireDeal(projectId, dealId, user);
    const patch: Partial<typeof eventProjectVendorDeals.$inferInsert> = { updatedAt: new Date() };
    if (dto.service !== undefined) patch.service = dto.service?.trim() || null;
    if (dto.status !== undefined) patch.status = dto.status;
    if (dto.amount !== undefined) patch.amount = money(dto.amount);
    if (dto.deposit !== undefined) patch.deposit = money(dto.deposit);
    if (dto.notes !== undefined) patch.notes = dto.notes?.trim() || null;
    if (dto.documentId !== undefined && dto.documentId !== existing.documentId) {
      if (dto.documentId) await this.documents.assertVisible(projectId, dto.documentId, user);
      patch.documentId = dto.documentId;
    }
    if (dto.restricted !== undefined && dto.restricted !== existing.restricted) {
      await this.assertMayRestrict(user, projectId);
      if (dto.restricted && (await this.tasks.deadlinesOf([dealId])).length > 0) {
        throw new BadRequestException(
          "Ce contrat a des échéances dans les tâches, visibles de tout le BDE. Supprime-les ou détache-les avant de le restreindre.",
        );
      }
      patch.restricted = dto.restricted;
    }
    const changes: Record<string, unknown> = fieldChanges(existing, patch, [
      "service",
      "status",
      "amount",
      "deposit",
      "restricted",
    ]);
    if (patch.notes !== undefined && patch.notes !== existing.notes)
      changes.notes = { changed: true };
    if (patch.documentId !== undefined) changes.document = { linked: patch.documentId !== null };
    await this.db
      .update(eventProjectVendorDeals)
      .set(patch)
      .where(eq(eventProjectVendorDeals.id, dealId));
    if (Object.keys(changes).length > 0) await this.record(user, dealId, "UPDATE", changes);
    return this.findOne(projectId, dealId, user);
  }

  async remove(projectId: string, dealId: string, user: AuthenticatedUser): Promise<void> {
    await this.requireDeal(projectId, dealId, user);
    const name = await this.vendorName(dealId);
    const at = new Date();
    await this.db
      .update(eventProjectVendorDeals)
      .set({ deletedAt: at, updatedAt: at })
      .where(eq(eventProjectVendorDeals.id, dealId));
    await this.record(user, dealId, "DELETE", { title: name });
    await this.tasks.removeForDeal(dealId, at, user);
  }

  async trash(
    projectId: string,
    user: AuthenticatedUser,
  ): Promise<{ id: string; title: string; deletedAt: Date | null }[]> {
    await this.projects.requireProject(projectId);
    const canSeeRestricted = await this.projects.canSeeRestricted(user, projectId);
    return this.db
      .select({
        id: eventProjectVendorDeals.id,
        title: eventVendors.name,
        deletedAt: eventProjectVendorDeals.deletedAt,
      })
      .from(eventProjectVendorDeals)
      .innerJoin(eventVendors, eq(eventVendors.id, eventProjectVendorDeals.vendorId))
      .where(
        and(
          eq(eventProjectVendorDeals.projectId, projectId),
          isNotNull(eventProjectVendorDeals.deletedAt),
          canSeeRestricted ? undefined : eq(eventProjectVendorDeals.restricted, false),
        ),
      )
      .orderBy(desc(eventProjectVendorDeals.deletedAt))
      .limit(200);
  }

  async restore(
    projectId: string,
    dealId: string,
    user: AuthenticatedUser,
  ): Promise<VendorDealView> {
    const deleted = await this.requireDeal(projectId, dealId, user, { deleted: true });
    await this.db
      .update(eventProjectVendorDeals)
      .set({ deletedAt: null, updatedAt: new Date() })
      .where(eq(eventProjectVendorDeals.id, dealId));
    await this.record(user, dealId, "UPDATE", { restored: true });
    await this.tasks.restoreForDeal(dealId, deleted.deletedAt!, user);
    return this.findOne(projectId, dealId, user);
  }

  /**
   * Every live deal of a vendor across projects, for the directory. Restricted
   * ones only for whoever may see them on THAT project (the bureau, its
   * responsables); the rest of the BDE sees the vendor worked there, not on what
   * terms, unless the deal is open.
   */
  async historyForVendor(vendorId: string, user: AuthenticatedUser): Promise<VendorHistoryLine[]> {
    await this.vendors.require(vendorId);
    const rows = await this.db
      .select({ deal: eventProjectVendorDeals, project: eventProjects })
      .from(eventProjectVendorDeals)
      .innerJoin(eventProjects, eq(eventProjects.id, eventProjectVendorDeals.projectId))
      .where(
        and(
          eq(eventProjectVendorDeals.vendorId, vendorId),
          isNull(eventProjectVendorDeals.deletedAt),
          isNull(eventProjects.deletedAt),
        ),
      )
      .orderBy(desc(eventProjects.startsAt));
    const restrictedProjects = [
      ...new Set(rows.filter((r) => r.deal.restricted).map((r) => r.project.id)),
    ];
    const allowed = new Set<string>();
    for (const projectId of restrictedProjects) {
      if (await this.projects.canSeeRestricted(user, projectId)) allowed.add(projectId);
    }
    return rows
      .filter((r) => !r.deal.restricted || allowed.has(r.project.id))
      .map(({ deal, project }) => ({
        dealId: deal.id,
        projectId: project.id,
        projectTitle: project.title,
        projectStartsAt: project.startsAt,
        status: deal.status,
        service: deal.service,
        amount: deal.amount,
      }));
  }

  // ── internals ─────────────────────────────────────────────────────────────

  private async findOne(
    projectId: string,
    dealId: string,
    user: AuthenticatedUser,
  ): Promise<VendorDealView> {
    const deal = await this.requireDeal(projectId, dealId, user);
    const [vendor] = await this.db
      .select()
      .from(eventVendors)
      .where(eq(eventVendors.id, deal.vendorId));
    return view(deal, vendor, await this.tasks.deadlinesOf([deal.id]));
  }

  /** 404, never 403, for a restricted deal: a guessed id does not confirm it exists. */
  private async requireDeal(
    projectId: string,
    dealId: string,
    user: AuthenticatedUser,
    opts: { deleted?: boolean } = {},
  ): Promise<EventProjectVendorDeal> {
    const [row] = await this.db
      .select()
      .from(eventProjectVendorDeals)
      .where(
        and(
          eq(eventProjectVendorDeals.id, dealId),
          eq(eventProjectVendorDeals.projectId, projectId),
          opts.deleted
            ? isNotNull(eventProjectVendorDeals.deletedAt)
            : isNull(eventProjectVendorDeals.deletedAt),
        ),
      )
      .limit(1);
    const visible =
      row && (!row.restricted || (await this.projects.canSeeRestricted(user, projectId)));
    if (!row || !visible) throw new NotFoundException("Contrat introuvable.");
    return row;
  }

  private async assertMayRestrict(user: AuthenticatedUser, projectId: string): Promise<void> {
    if (!(await this.projects.canSeeRestricted(user, projectId))) {
      throw new ForbiddenException(
        "Seuls le bureau et les responsables du projet peuvent restreindre un contrat.",
      );
    }
  }

  private async vendorName(dealId: string): Promise<string> {
    const [row] = await this.db
      .select({ name: eventVendors.name })
      .from(eventProjectVendorDeals)
      .innerJoin(eventVendors, eq(eventVendors.id, eventProjectVendorDeals.vendorId))
      .where(eq(eventProjectVendorDeals.id, dealId));
    return row?.name ?? "";
  }

  private async record(
    user: AuthenticatedUser,
    dealId: string,
    action: AuditAction,
    changes: Record<string, unknown>,
  ): Promise<void> {
    await this.audit.record({
      userId: user.sub,
      entityType: DEAL_ENTITY,
      entityId: dealId,
      action,
      changes,
    });
  }
}

/** Euros to the DECIMAL(10,2) string the column stores; null clears it. */
export function money(value: number | null | undefined): string | null {
  return value === null || value === undefined ? null : value.toFixed(2);
}

function view(
  deal: EventProjectVendorDeal,
  vendor: EventVendor,
  deadlines: DealDeadline[],
): VendorDealView {
  const { deletedAt: _d, createdBy: _c, ...rest } = deal;
  return {
    ...rest,
    deadlines: deadlines
      .filter((t) => t.vendorDealId === deal.id)
      .map(({ vendorDealId: _v, ...t }) => t),
    vendor: {
      id: vendor.id,
      name: vendor.name,
      category: vendor.category,
      contactName: vendor.contactName,
      email: vendor.email,
      phone: vendor.phone,
      website: vendor.website,
    },
  };
}
