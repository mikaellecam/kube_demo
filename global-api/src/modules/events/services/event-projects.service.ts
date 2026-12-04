import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { and, desc, eq, inArray, isNotNull, isNull, sql, type SQL } from "drizzle-orm";
import { DATABASE_CONNECTION, type Database } from "@common/database/database.module";
import { hasFullAccess, type AuthenticatedUser } from "@common/auth/types";
import { StudentsService } from "@modules/students/services/students.service";
import { EventChecklistService } from "./event-checklist.service";
import { AuditService, type AuditAction } from "@common/audit/audit.service";
import { students } from "@modules/students/entities/student.schema";
import { BdeInfoService } from "@modules/organizations/services/bde-info.service";
import { BdePoleMembersService } from "@modules/bde/services/bde-pole-members.service";
import { events, type Event } from "../entities/event.schema";
import {
  eventProjectResponsables,
  eventProjects,
  eventProjectTypes,
  type EventProject,
} from "../entities/event-project.schema";
import {
  CreateEventProjectDto,
  EventProjectQueryDto,
  SaveDebriefDto,
  UpdateEventProjectDto,
} from "../dto/event-project.dto";
import { eventProjectTasks } from "../entities/event-project-task.schema";
import { eventProjectDocuments } from "../entities/event-project-document.schema";
import { eventProjectBlocks } from "../entities/event-project-block.schema";
import { eventProjectShifts } from "../entities/event-project-shift.schema";
import { eventProjectVendorDeals, eventVendors } from "../entities/event-vendor.schema";
import { eventProjectBudgetLines } from "../entities/event-project-budget.schema";
import {
  BLOCK_ENTITY,
  BUDGET_ENTITY,
  DEAL_ENTITY,
  DOCUMENT_ENTITY,
  SHIFT_ENTITY,
  feedChanges,
  fieldChanges,
  peopleChange,
  PROJECT_ENTITY,
  TASK_ENTITY,
} from "./project-activity";

export interface ProjectPerson {
  id: string;
  firstName: string;
  lastName: string;
}

export interface ProjectTypeRef {
  id: string;
  name: string;
}

export interface ProjectTypeView extends ProjectTypeRef {
  defaultCharacteristicIds: string[];
}

export type ProjectAppEvent = Pick<
  Event,
  "id" | "title" | "startsAt" | "endsAt" | "moderationStatus" | "registrationMode"
>;

export interface EventProjectSummary extends Pick<
  EventProject,
  "id" | "title" | "status" | "startsAt" | "endsAt" | "location" | "characteristicIds"
> {
  /**
   * Null until chosen. Shown even after the type is deleted: a project keeps
   * the name it was filed under.
   */
  type: ProjectTypeRef | null;
  responsables: ProjectPerson[];
  appEventCount: number;
  /** Tasks not done whose J-x day is past, the dashboard's "En retard" rule (GENERAL-175). */
  overdueTaskCount: number;
}

export interface EventProjectDetail
  extends EventProjectSummary, Pick<EventProject, "description" | "createdAt" | "updatedAt"> {
  appEvents: ProjectAppEvent[];
  /** The live edition this one was copied from (GENERAL-173), if any. */
  copiedFrom: { id: string; title: string; startsAt: Date | null } | null;
}

/** One line of a project's activity feed (GENERAL-164). */
export interface ProjectActivityEntry {
  id: string;
  at: Date;
  action: AuditAction;
  entityType: string;
  entityId: string;
  /** The project's or task's current title, even once deleted. */
  entityLabel: string;
  changes: Record<string, unknown> | null;
  actorName: string | null;
  impersonatorName: string | null;
}

const APP_EVENT_COLUMNS = {
  id: events.id,
  title: events.title,
  startsAt: events.startsAt,
  endsAt: events.endsAt,
  moderationStatus: events.moderationStatus,
  registrationMode: events.registrationMode,
};

/**
 * Owns `event_projects`, `event_project_responsables` and `event_project_types`
 * (GENERAL-161), and the `events.project_id` link, which only this service writes. Access is decided by
 * the controller's groups alone (BDI, BDE staff): there are no per-project roles.
 */
@Injectable()
export class EventProjectsService {
  constructor(
    @Inject(DATABASE_CONNECTION) private readonly db: Database,
    private readonly bdeInfo: BdeInfoService,
    private readonly poleMembers: BdePoleMembersService,
    private readonly audit: AuditService,
    private readonly students: StudentsService,
    private readonly checklist: EventChecklistService,
  ) {}

  async list(query: EventProjectQueryDto): Promise<EventProjectSummary[]> {
    const conditions: SQL[] = [isNull(eventProjects.deletedAt)];
    if (query.status) conditions.push(eq(eventProjects.status, query.status));
    const rows = await this.db
      .select()
      .from(eventProjects)
      .where(and(...conditions))
      .orderBy(desc(eventProjects.startsAt));
    return this.summarise(rows);
  }

  people(): Promise<ProjectPerson[]> {
    return this.poleMembers.listCurrentPeople();
  }

  /** The BDE's own app events not yet in a project: what "Rattacher" offers. */
  async attachableEvents(): Promise<ProjectAppEvent[]> {
    const bdeOrgId = await this.bdeOrgId();
    return this.db
      .select(APP_EVENT_COLUMNS)
      .from(events)
      .where(
        and(isNull(events.deletedAt), isNull(events.projectId), eq(events.ownerOrgId, bdeOrgId)),
      )
      .orderBy(desc(events.startsAt))
      .limit(200);
  }

  async findById(id: string): Promise<EventProjectDetail> {
    const project = await this.requireProject(id);
    const [[summary], appEvents, [copiedFrom]] = await Promise.all([
      this.summarise([project]),
      this.db
        .select(APP_EVENT_COLUMNS)
        .from(events)
        .where(and(eq(events.projectId, id), isNull(events.deletedAt)))
        .orderBy(events.startsAt),
      project.copiedFromId
        ? this.db
            .select({
              id: eventProjects.id,
              title: eventProjects.title,
              startsAt: eventProjects.startsAt,
            })
            .from(eventProjects)
            .where(and(eq(eventProjects.id, project.copiedFromId), isNull(eventProjects.deletedAt)))
        : [],
    ]);
    return {
      ...summary,
      description: project.description,
      createdAt: project.createdAt,
      updatedAt: project.updatedAt,
      appEvents,
      copiedFrom: copiedFrom ?? null,
    };
  }

  /** `copiedFromId`: set by `EventProjectCopyService` only, never from a request body. */
  async create(
    dto: CreateEventProjectDto,
    user: AuthenticatedUser,
    copiedFromId?: string,
  ): Promise<EventProjectDetail> {
    assertSpan(dto.startsAt, dto.endsAt);
    const type = dto.typeId ? await this.liveType(dto.typeId) : null;
    // A project can start as a bare name: its creator answers for it until
    // someone else is named.
    const responsableIds = dto.responsableIds
      ? unique(dto.responsableIds)
      : [await this.creatorAsResponsable(user)];
    await this.assertCurrentMembers(responsableIds);
    // The type pre-ticks its characteristics; the BDE adjusts them afterwards.
    const characteristicIds = dto.characteristicIds
      ? unique(dto.characteristicIds)
      : (type?.defaultCharacteristicIds ?? []);
    if (dto.characteristicIds) await this.checklist.assertLiveCharacteristics(characteristicIds);
    const id = await this.db.transaction(async (tx) => {
      const [row] = await tx
        .insert(eventProjects)
        .values({
          title: dto.title,
          typeId: type?.id ?? null,
          status: dto.status ?? "PREPARATION",
          startsAt: dto.startsAt ? new Date(dto.startsAt) : null,
          endsAt: dto.endsAt ? new Date(dto.endsAt) : null,
          location: dto.location || null,
          description: dto.description || null,
          characteristicIds,
          copiedFromId: copiedFromId ?? null,
          createdBy: user.sub,
        })
        .returning({ id: eventProjects.id });
      await tx
        .insert(eventProjectResponsables)
        .values(responsableIds.map((studentId) => ({ projectId: row.id, studentId })));
      return row.id;
    });
    await this.record(user, id, "CREATE", { title: dto.title });
    return this.findById(id);
  }

  async update(
    id: string,
    dto: UpdateEventProjectDto,
    user: AuthenticatedUser,
  ): Promise<EventProjectDetail> {
    const existing = await this.requireProject(id);
    const startsAt = dto.startsAt === undefined ? existing.startsAt?.toISOString() : dto.startsAt;
    const endsAt = dto.endsAt === undefined ? existing.endsAt?.toISOString() : dto.endsAt;
    assertSpan(startsAt, endsAt);

    const patch: Partial<typeof eventProjects.$inferInsert> = { updatedAt: new Date() };
    if (dto.title !== undefined) patch.title = dto.title;
    if (dto.typeId !== undefined && dto.typeId !== existing.typeId) {
      const type = await this.liveType(dto.typeId);
      patch.typeId = type.id;
      // A project created as a bare name gets its type's characteristics when
      // the type is first set, as it would have at creation; once anything is
      // ticked, the BDE's choice stands. The controller then syncs the checklist.
      if (existing.characteristicIds.length === 0) {
        patch.characteristicIds = type.defaultCharacteristicIds;
      }
    }
    if (dto.status !== undefined) patch.status = dto.status;
    if (dto.startsAt !== undefined) patch.startsAt = dto.startsAt ? new Date(dto.startsAt) : null;
    if (dto.endsAt !== undefined) patch.endsAt = dto.endsAt ? new Date(dto.endsAt) : null;
    if (dto.location !== undefined) patch.location = dto.location || null;
    if (dto.description !== undefined) patch.description = dto.description || null;

    const current = await this.responsableIdsOf(id);
    const wanted = dto.responsableIds ? unique(dto.responsableIds) : current;
    const added = wanted.filter((s) => !current.includes(s));
    const removed = current.filter((s) => !wanted.includes(s));
    // Only newcomers must sit in a pôle now: last year's responsable stays on
    // last year's project when someone fixes its date.
    await this.assertCurrentMembers(added);

    const changes: Record<string, unknown> = fieldChanges(existing, patch, [
      "title",
      "status",
      "startsAt",
      "endsAt",
      "location",
    ]);
    if (patch.description !== undefined && patch.description !== existing.description) {
      changes.description = { changed: true };
    }
    if (patch.typeId) {
      const names = await this.typeNames(
        [existing.typeId, patch.typeId].filter((t): t is string => !!t),
      );
      changes.type = {
        old: existing.typeId ? (names.get(existing.typeId) ?? null) : null,
        new: names.get(patch.typeId),
      };
    }
    if (patch.characteristicIds?.length) {
      const names = await this.checklist.characteristicNames(patch.characteristicIds);
      changes.characteristics = {
        added: patch.characteristicIds.map((c) => names.get(c)).filter((n) => !!n),
        removed: [],
      };
    }
    const responsables = peopleChange(added, removed, await this.namesOf([...added, ...removed]));
    if (responsables) changes.responsables = responsables;

    await this.db.transaction(async (tx) => {
      await tx.update(eventProjects).set(patch).where(eq(eventProjects.id, id));
      if (removed.length > 0) {
        await tx
          .update(eventProjectResponsables)
          .set({ deletedAt: new Date(), updatedAt: new Date() })
          .where(
            and(
              eq(eventProjectResponsables.projectId, id),
              inArray(eventProjectResponsables.studentId, removed),
              isNull(eventProjectResponsables.deletedAt),
            ),
          );
      }
      if (added.length > 0) {
        await tx
          .insert(eventProjectResponsables)
          .values(added.map((studentId) => ({ projectId: id, studentId })));
      }
    });
    if (Object.keys(changes).length > 0) await this.record(user, id, "UPDATE", changes);
    return this.findById(id);
  }

  async remove(id: string, user: AuthenticatedUser): Promise<void> {
    const project = await this.requireProject(id);
    const [{ count }] = await this.db
      .select({ count: sql<number>`count(*)::int` })
      .from(events)
      .where(and(eq(events.projectId, id), isNull(events.deletedAt)));
    if (count > 0) {
      throw new ConflictException(
        "Détache d'abord les événements de l'application liés à ce projet.",
      );
    }
    await this.db
      .update(eventProjects)
      .set({ deletedAt: new Date(), updatedAt: new Date() })
      .where(eq(eventProjects.id, id));
    await this.record(user, id, "DELETE", { title: project.title });
  }

  /** Deleted projects, newest deletion first: what "Projets supprimés" offers back. */
  async trash(): Promise<{ id: string; title: string; deletedAt: Date | null }[]> {
    return this.db
      .select({
        id: eventProjects.id,
        title: eventProjects.title,
        deletedAt: eventProjects.deletedAt,
      })
      .from(eventProjects)
      .where(isNotNull(eventProjects.deletedAt))
      .orderBy(desc(eventProjects.deletedAt))
      .limit(200);
  }

  async restore(id: string, user: AuthenticatedUser): Promise<EventProjectDetail> {
    const [row] = await this.db
      .update(eventProjects)
      .set({ deletedAt: null, updatedAt: new Date() })
      .where(and(eq(eventProjects.id, id), isNotNull(eventProjects.deletedAt)))
      .returning({ id: eventProjects.id });
    if (!row) throw new NotFoundException("Aucun projet supprimé à restaurer.");
    await this.record(user, id, "UPDATE", { restored: true });
    return this.findById(id);
  }

  /**
   * The project's feed: its own rows and its tasks', deleted tasks included,
   * newest first. Restricted documents are left out of the query itself for
   * whoever may not see them, so their titles and changes never leave the API;
   * restricted vendor deals likewise (GENERAL-171).
   */
  async activity(id: string, user: AuthenticatedUser): Promise<ProjectActivityEntry[]> {
    const project = await this.requireProject(id);
    const canSeeRestricted = await this.canSeeRestricted(user, id);
    const [tasks, documents, blocks, shifts, deals, budgetLines] = await Promise.all([
      this.db
        .select({ id: eventProjectTasks.id, title: eventProjectTasks.title })
        .from(eventProjectTasks)
        .where(eq(eventProjectTasks.projectId, id)),
      this.db
        .select({ id: eventProjectDocuments.id, title: eventProjectDocuments.title })
        .from(eventProjectDocuments)
        .where(
          and(
            eq(eventProjectDocuments.projectId, id),
            canSeeRestricted ? undefined : eq(eventProjectDocuments.restricted, false),
          ),
        ),
      this.db
        .select({ id: eventProjectBlocks.id, title: eventProjectBlocks.title })
        .from(eventProjectBlocks)
        .where(eq(eventProjectBlocks.projectId, id)),
      this.db
        .select({ id: eventProjectShifts.id, title: eventProjectShifts.role })
        .from(eventProjectShifts)
        .where(eq(eventProjectShifts.projectId, id)),
      this.db
        .select({ id: eventProjectVendorDeals.id, title: eventVendors.name })
        .from(eventProjectVendorDeals)
        .innerJoin(eventVendors, eq(eventVendors.id, eventProjectVendorDeals.vendorId))
        .where(
          and(
            eq(eventProjectVendorDeals.projectId, id),
            canSeeRestricted ? undefined : eq(eventProjectVendorDeals.restricted, false),
          ),
        ),
      this.db
        .select({ id: eventProjectBudgetLines.id, title: eventProjectBudgetLines.label })
        .from(eventProjectBudgetLines)
        .where(eq(eventProjectBudgetLines.projectId, id)),
    ]);
    const titleOf = new Map<string, string>([
      [project.id, project.title],
      ...[...tasks, ...documents, ...blocks, ...shifts, ...deals, ...budgetLines].map(
        (t): [string, string] => [t.id, t.title],
      ),
    ]);
    const rows = await this.audit.trailOfEntities([
      { entityType: PROJECT_ENTITY, entityIds: [id] },
      { entityType: TASK_ENTITY, entityIds: tasks.map((t) => t.id) },
      { entityType: DOCUMENT_ENTITY, entityIds: documents.map((d) => d.id) },
      { entityType: BLOCK_ENTITY, entityIds: blocks.map((b) => b.id) },
      { entityType: SHIFT_ENTITY, entityIds: shifts.map((s) => s.id) },
      { entityType: DEAL_ENTITY, entityIds: deals.map((d) => d.id) },
      { entityType: BUDGET_ENTITY, entityIds: budgetLines.map((l) => l.id) },
    ]);
    return rows.map((r) => ({
      id: r.id,
      at: r.at,
      action: r.action,
      entityType: r.entityType,
      entityId: r.entityId,
      entityLabel: titleOf.get(r.entityId) ?? "",
      changes: feedChanges(r.action, r.changes),
      actorName: r.actorName,
      impersonatorName: r.impersonatorName,
    }));
  }

  async attach(id: string, eventId: string, user: AuthenticatedUser): Promise<EventProjectDetail> {
    await this.requireProject(id);
    const event = await this.requireEvent(eventId);
    if (event.ownerOrgId !== (await this.bdeOrgId())) {
      throw new BadRequestException("Seuls les événements du BDE peuvent rejoindre un projet.");
    }
    if (event.projectId && event.projectId !== id) {
      throw new ConflictException("Cet événement appartient déjà à un autre projet.");
    }
    await this.db
      .update(events)
      .set({ projectId: id, updatedAt: new Date() })
      .where(eq(events.id, eventId));
    await this.record(user, id, "UPDATE", {
      appEvent: { id: eventId, title: event.title, linked: true },
    });
    return this.findById(id);
  }

  async detach(id: string, eventId: string, user: AuthenticatedUser): Promise<EventProjectDetail> {
    const event = await this.requireEvent(eventId);
    if (event.projectId !== id) {
      throw new NotFoundException("Cet événement n'est pas lié à ce projet.");
    }
    await this.db
      .update(events)
      .set({ projectId: null, updatedAt: new Date() })
      .where(eq(events.id, eventId));
    await this.record(user, id, "UPDATE", {
      appEvent: { id: eventId, title: event.title, linked: false },
    });
    return this.findById(id);
  }

  /**
   * For `EventsService.create`: the project an app event is drafted from must
   * exist, and the event then belongs to the BDE. Returns the BDE org id.
   */
  async bdeOrgIdForNewAppEvent(projectId: string): Promise<string> {
    await this.requireProject(projectId);
    return this.bdeOrgId();
  }

  // ── project types ───────────────────────────────────────────────────────────

  listTypes(): Promise<ProjectTypeView[]> {
    return this.db
      .select({
        id: eventProjectTypes.id,
        name: eventProjectTypes.name,
        defaultCharacteristicIds: eventProjectTypes.defaultCharacteristicIds,
      })
      .from(eventProjectTypes)
      .where(isNull(eventProjectTypes.deletedAt))
      .orderBy(eventProjectTypes.name);
  }

  async createType(
    name: string,
    defaultCharacteristicIds: string[] = [],
  ): Promise<ProjectTypeView> {
    const clean = name.trim();
    await this.assertTypeNameFree(clean);
    const defaults = unique(defaultCharacteristicIds);
    await this.checklist.assertLiveCharacteristics(defaults);
    const [row] = await this.db
      .insert(eventProjectTypes)
      .values({ name: clean, defaultCharacteristicIds: defaults })
      .returning({
        id: eventProjectTypes.id,
        name: eventProjectTypes.name,
        defaultCharacteristicIds: eventProjectTypes.defaultCharacteristicIds,
      });
    return row;
  }

  /** Rename a type or change what it pre-ticks; existing projects keep their own ticks. */
  async updateType(
    id: string,
    dto: { name?: string; defaultCharacteristicIds?: string[] },
  ): Promise<ProjectTypeView> {
    await this.assertLiveType(id);
    const patch: Partial<typeof eventProjectTypes.$inferInsert> = { updatedAt: new Date() };
    if (dto.name !== undefined) {
      const clean = dto.name.trim();
      await this.assertTypeNameFree(clean, id);
      patch.name = clean;
    }
    if (dto.defaultCharacteristicIds !== undefined) {
      const defaults = unique(dto.defaultCharacteristicIds);
      await this.checklist.assertLiveCharacteristics(defaults);
      patch.defaultCharacteristicIds = defaults;
    }
    const [row] = await this.db
      .update(eventProjectTypes)
      .set(patch)
      .where(eq(eventProjectTypes.id, id))
      .returning({
        id: eventProjectTypes.id,
        name: eventProjectTypes.name,
        defaultCharacteristicIds: eventProjectTypes.defaultCharacteristicIds,
      });
    return row;
  }

  /**
   * Tick the project's characteristics (GENERAL-168). Logged by name; the
   * caller then syncs the checklist (`EventProjectTasksService.syncChecklist`),
   * which owns the tasks this adds or removes.
   */
  async setCharacteristics(
    id: string,
    characteristicIds: string[],
    user: AuthenticatedUser,
  ): Promise<void> {
    const project = await this.requireProject(id);
    const wanted = unique(characteristicIds);
    await this.checklist.assertLiveCharacteristics(
      wanted.filter((c) => !project.characteristicIds.includes(c)),
    );
    const added = wanted.filter((c) => !project.characteristicIds.includes(c));
    const removed = project.characteristicIds.filter((c) => !wanted.includes(c));
    if (added.length === 0 && removed.length === 0) return;
    await this.db
      .update(eventProjects)
      .set({ characteristicIds: wanted, updatedAt: new Date() })
      .where(eq(eventProjects.id, id));
    const names = await this.checklist.characteristicNames([...added, ...removed]);
    await this.record(user, id, "UPDATE", {
      characteristics: {
        added: added.map((c) => names.get(c) ?? "?"),
        removed: removed.map((c) => names.get(c) ?? "?"),
      },
    });
  }

  /** Soft: projects filed under it keep pointing at it and keep showing its name. */
  async removeType(id: string): Promise<void> {
    await this.assertLiveType(id);
    await this.db
      .update(eventProjectTypes)
      .set({ deletedAt: new Date(), updatedAt: new Date() })
      .where(eq(eventProjectTypes.id, id));
  }

  // ── shared with EventProjectTasksService ──────────────────────────────────

  async requireProject(id: string): Promise<EventProject> {
    const [row] = await this.db
      .select()
      .from(eventProjects)
      .where(and(eq(eventProjects.id, id), isNull(eventProjects.deletedAt)))
      .limit(1);
    if (!row) throw new NotFoundException("Projet introuvable.");
    return row;
  }

  private async requireEvent(id: string): Promise<Event> {
    const [row] = await this.db
      .select()
      .from(events)
      .where(and(eq(events.id, id), isNull(events.deletedAt)))
      .limit(1);
    if (!row) throw new NotFoundException("Événement introuvable.");
    return row;
  }

  // ── internals ─────────────────────────────────────────────────────────────

  private async record(
    user: AuthenticatedUser,
    projectId: string,
    action: AuditAction,
    changes: Record<string, unknown>,
  ): Promise<void> {
    await this.audit.record({
      userId: user.sub,
      entityType: PROJECT_ENTITY,
      entityId: projectId,
      action,
      changes,
    });
  }

  /** Deleted types included: a change can name a type deleted since. */
  private async typeNames(ids: string[]): Promise<Map<string, string>> {
    const rows = await this.db
      .select({ id: eventProjectTypes.id, name: eventProjectTypes.name })
      .from(eventProjectTypes)
      .where(inArray(eventProjectTypes.id, ids));
    return new Map(rows.map((r) => [r.id, r.name]));
  }

  private async liveType(id: string): Promise<ProjectTypeView> {
    const [row] = await this.db
      .select({
        id: eventProjectTypes.id,
        name: eventProjectTypes.name,
        defaultCharacteristicIds: eventProjectTypes.defaultCharacteristicIds,
      })
      .from(eventProjectTypes)
      .where(and(eq(eventProjectTypes.id, id), isNull(eventProjectTypes.deletedAt)))
      .limit(1);
    if (!row) throw new NotFoundException("Type de projet introuvable.");
    return row;
  }

  private async assertLiveType(id: string): Promise<void> {
    const [row] = await this.db
      .select({ id: eventProjectTypes.id })
      .from(eventProjectTypes)
      .where(and(eq(eventProjectTypes.id, id), isNull(eventProjectTypes.deletedAt)))
      .limit(1);
    if (!row) throw new NotFoundException("Type de projet introuvable.");
  }

  /** The unique index would refuse it too; this gives the BDE a sentence, not a 500. */
  private async assertTypeNameFree(name: string, exceptId?: string): Promise<void> {
    if (!name) throw new BadRequestException("Le nom du type est vide.");
    const [clash] = await this.db
      .select({ id: eventProjectTypes.id })
      .from(eventProjectTypes)
      .where(
        and(
          sql`lower(${eventProjectTypes.name}) = lower(${name})`,
          isNull(eventProjectTypes.deletedAt),
        ),
      )
      .limit(1);
    if (clash && clash.id !== exceptId) throw new ConflictException("Ce type existe déjà.");
  }

  private async bdeOrgId(): Promise<string> {
    const bde = await this.bdeInfo.get();
    if (!bde) throw new BadRequestException("L'organisation du BDE n'est pas encore configurée.");
    return bde.organizationId;
  }

  private async responsableIdsOf(projectId: string): Promise<string[]> {
    const rows = await this.db
      .select({ studentId: eventProjectResponsables.studentId })
      .from(eventProjectResponsables)
      .where(
        and(
          eq(eventProjectResponsables.projectId, projectId),
          isNull(eventProjectResponsables.deletedAt),
        ),
      );
    return rows.map((r) => r.studentId);
  }

  /** The student behind a login, for the "mine" views; null for an account with none. */
  myStudentId(user: AuthenticatedUser): Promise<string | null> {
    return this.students.findIdByAuthUser(user.sub);
  }

  /** The bilan's debrief: what worked, what to change. Every BDE member writes it. */
  async saveDebrief(
    id: string,
    dto: SaveDebriefDto,
    user: AuthenticatedUser,
  ): Promise<{ worked: string | null; improve: string | null }> {
    const existing = await this.requireProject(id);
    const worked = dto.worked === undefined ? existing.debriefWorked : dto.worked?.trim() || null;
    const improve =
      dto.improve === undefined ? existing.debriefImprove : dto.improve?.trim() || null;
    if (worked !== existing.debriefWorked || improve !== existing.debriefImprove) {
      await this.db
        .update(eventProjects)
        .set({ debriefWorked: worked, debriefImprove: improve, updatedAt: new Date() })
        .where(eq(eventProjects.id, id));
      await this.record(user, id, "UPDATE", { debrief: { changed: true } });
    }
    return { worked, improve };
  }

  /**
   * Who sees a project's restricted items (documents now, vendors later): the
   * bureau (`hasFullAccess`, BDI included) and the project's live responsables,
   * matched on the person behind the login. Nobody else, grant or not.
   */
  async canSeeRestricted(user: AuthenticatedUser, projectId: string): Promise<boolean> {
    if (hasFullAccess(user)) return true;
    const studentId = await this.students.findIdByAuthUser(user.sub);
    if (!studentId) return false;
    const [row] = await this.db
      .select({ id: eventProjectResponsables.id })
      .from(eventProjectResponsables)
      .where(
        and(
          eq(eventProjectResponsables.projectId, projectId),
          eq(eventProjectResponsables.studentId, studentId),
          isNull(eventProjectResponsables.deletedAt),
        ),
      )
      .limit(1);
    return !!row;
  }

  /** "First Last" per student id, for the names an activity row keeps. */
  async namesOf(studentIds: string[]): Promise<Map<string, string>> {
    if (studentIds.length === 0) return new Map();
    const rows = await this.db
      .select({ id: students.id, firstName: students.firstName, lastName: students.lastName })
      .from(students)
      .where(inArray(students.id, studentIds));
    return new Map(rows.map((r) => [r.id, `${r.firstName} ${r.lastName}`]));
  }

  /** The person behind the login, as a project's default responsable. */
  private async creatorAsResponsable(user: AuthenticatedUser): Promise<string> {
    const studentId = await this.students.findIdByAuthUser(user.sub);
    const members = new Set((await this.poleMembers.listCurrentPeople()).map((p) => p.id));
    if (!studentId || !members.has(studentId)) {
      throw new BadRequestException(
        "Ton compte n'est pas membre d'un pôle du BDE : choisis un·e responsable pour ce projet.",
      );
    }
    return studentId;
  }

  async assertCurrentMembers(studentIds: string[]): Promise<void> {
    if (studentIds.length === 0) return;
    const members = new Set((await this.poleMembers.listCurrentPeople()).map((p) => p.id));
    if (studentIds.some((id) => !members.has(id))) {
      throw new BadRequestException("Un·e responsable doit être membre d'un pôle du BDE.");
    }
  }

  /** Responsables and app event counts for a page of projects, two queries total. */
  private async summarise(rows: EventProject[]): Promise<EventProjectSummary[]> {
    if (rows.length === 0) return [];
    const ids = rows.map((r) => r.id);
    const typeIds = [...new Set(rows.map((r) => r.typeId).filter((t): t is string => !!t))];
    const [people, counts, types, overdue] = await Promise.all([
      this.db
        .select({
          projectId: eventProjectResponsables.projectId,
          id: students.id,
          firstName: students.firstName,
          lastName: students.lastName,
        })
        .from(eventProjectResponsables)
        .innerJoin(students, eq(students.id, eventProjectResponsables.studentId))
        .where(
          and(
            inArray(eventProjectResponsables.projectId, ids),
            isNull(eventProjectResponsables.deletedAt),
          ),
        )
        .orderBy(students.lastName, students.firstName),
      this.db
        .select({ projectId: events.projectId, count: sql<number>`count(*)::int` })
        .from(events)
        .where(and(inArray(events.projectId, ids), isNull(events.deletedAt)))
        .groupBy(events.projectId),
      // Deleted types included on purpose: the project still shows its name.
      this.db
        .select({ id: eventProjectTypes.id, name: eventProjectTypes.name })
        .from(eventProjectTypes)
        .where(inArray(eventProjectTypes.id, typeIds)),
      this.db
        .select({ projectId: eventProjectTasks.projectId, count: sql<number>`count(*)::int` })
        .from(eventProjectTasks)
        .innerJoin(eventProjects, eq(eventProjects.id, eventProjectTasks.projectId))
        .where(
          and(
            inArray(eventProjectTasks.projectId, ids),
            isNull(eventProjectTasks.deletedAt),
            sql`${eventProjectTasks.status} <> 'DONE'`,
            // Days in Paris, like the dashboard: due on day J-x, late from the next day.
            sql`(${eventProjects.startsAt} AT TIME ZONE 'Europe/Paris')::date + ${eventProjectTasks.dueOffsetDays} < (now() AT TIME ZONE 'Europe/Paris')::date`,
          ),
        )
        .groupBy(eventProjectTasks.projectId),
    ]);
    const countOf = new Map(counts.map((c) => [c.projectId, c.count]));
    const overdueOf = new Map(overdue.map((c) => [c.projectId, c.count]));
    const typeOf = new Map(types.map((t) => [t.id, t]));
    return rows.map((r) => ({
      id: r.id,
      title: r.title,
      type: r.typeId ? (typeOf.get(r.typeId) ?? { id: r.typeId, name: "" }) : null,
      status: r.status,
      startsAt: r.startsAt,
      endsAt: r.endsAt,
      location: r.location,
      characteristicIds: r.characteristicIds,
      responsables: people
        .filter((p) => p.projectId === r.id)
        .map(({ id, firstName, lastName }) => ({ id, firstName, lastName })),
      appEventCount: countOf.get(r.id) ?? 0,
      overdueTaskCount: overdueOf.get(r.id) ?? 0,
    }));
  }
}

function unique(ids: string[]): string[] {
  return [...new Set(ids)];
}

function assertSpan(startsAt: string | null | undefined, endsAt: string | null | undefined): void {
  if (endsAt && !startsAt) {
    throw new BadRequestException("Indique le début du projet avant sa fin.");
  }
  if (startsAt && endsAt && new Date(endsAt) < new Date(startsAt)) {
    throw new BadRequestException("La fin du projet ne peut pas précéder son début.");
  }
}
