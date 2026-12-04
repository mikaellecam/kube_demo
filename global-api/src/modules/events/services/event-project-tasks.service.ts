import { BadRequestException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { and, asc, desc, eq, inArray, isNotNull, isNull, or, sql } from "drizzle-orm";
import { DATABASE_CONNECTION, type Database } from "@common/database/database.module";
import type { AuthenticatedUser } from "@common/auth/types";
import { AuditService, type AuditAction } from "@common/audit/audit.service";
import { students } from "@modules/students/entities/student.schema";
import {
  eventProjectTaskAssignees,
  eventProjectTasks,
  type EventProjectTask,
  type EventTaskChecklistItem,
  type EventTaskStatus,
} from "../entities/event-project-task.schema";
import { eventProjects, type EventProject } from "../entities/event-project.schema";
import { eventProjectVendorDeals, eventVendors } from "../entities/event-vendor.schema";
import { CreateEventTaskDto, UpdateEventTaskDto } from "../dto/event-project-task.dto";
import { EventProjectsService, type ProjectPerson } from "./event-projects.service";
import { fieldChanges, peopleChange, PROJECT_ENTITY, TASK_ENTITY } from "./project-activity";
import { EventChecklistService, itemApplies } from "./event-checklist.service";
import { EventProjectDocumentsService } from "./event-project-documents.service";

/** A task assigned to the caller, from any open project (GENERAL-175). */
export interface MyTaskView extends Pick<
  EventProjectTask,
  "id" | "title" | "status" | "priority" | "dueOffsetDays" | "isMilestone" | "labels"
> {
  project: Pick<EventProject, "id" | "title" | "startsAt">;
}

/** The label every task the regulatory checklist creates carries. */
export const CHECKLIST_LABEL = "Réglementaire";

export interface EventTaskView extends Omit<EventProjectTask, "deletedAt" | "createdBy"> {
  assignees: ProjectPerson[];
  /** A checklist task whose item no longer applies since a characteristic was unticked. */
  checklistStale: boolean;
  /** Its checklist item wants a supporting document before the task can be done. */
  requiresDocument: boolean;
  /** The vendor deal this task is a deadline of (GENERAL-177). */
  vendorDeal: { id: string; vendorName: string; service: string | null } | null;
}

/** A deal's deadline, as its row on the Prestataires tab lists it. */
export type DealDeadline = Pick<EventProjectTask, "id" | "title" | "status" | "dueOffsetDays"> & {
  vendorDealId: string;
};

/**
 * Owns `event_project_tasks` and their assignees (GENERAL-162): the board of an
 * event project. Same access as the project itself, decided by the controller's
 * groups; this service only checks that the task belongs to the project in the
 * URL, so one project's id cannot reach another's tasks.
 */
@Injectable()
export class EventProjectTasksService {
  constructor(
    @Inject(DATABASE_CONNECTION) private readonly db: Database,
    private readonly projects: EventProjectsService,
    private readonly audit: AuditService,
    private readonly checklist: EventChecklistService,
    private readonly documents: EventProjectDocumentsService,
  ) {}

  /** "Mes tâches": every live task assigned to the caller on a project still in preparation. */
  async mine(user: AuthenticatedUser): Promise<MyTaskView[]> {
    const studentId = await this.projects.myStudentId(user);
    if (!studentId) return [];
    const rows = await this.db
      .select({
        id: eventProjectTasks.id,
        title: eventProjectTasks.title,
        status: eventProjectTasks.status,
        priority: eventProjectTasks.priority,
        dueOffsetDays: eventProjectTasks.dueOffsetDays,
        isMilestone: eventProjectTasks.isMilestone,
        labels: eventProjectTasks.labels,
        project: {
          id: eventProjects.id,
          title: eventProjects.title,
          startsAt: eventProjects.startsAt,
        },
      })
      .from(eventProjectTaskAssignees)
      .innerJoin(eventProjectTasks, eq(eventProjectTasks.id, eventProjectTaskAssignees.taskId))
      .innerJoin(eventProjects, eq(eventProjects.id, eventProjectTasks.projectId))
      .where(
        and(
          eq(eventProjectTaskAssignees.studentId, studentId),
          isNull(eventProjectTaskAssignees.deletedAt),
          isNull(eventProjectTasks.deletedAt),
          isNull(eventProjects.deletedAt),
          inArray(eventProjects.status, ["PREPARATION", "READY"]),
        ),
      )
      .orderBy(asc(eventProjects.startsAt), asc(eventProjectTasks.position));
    return rows;
  }

  async list(projectId: string): Promise<EventTaskView[]> {
    await this.projects.requireProject(projectId);
    const rows = await this.db
      .select()
      .from(eventProjectTasks)
      .where(and(eq(eventProjectTasks.projectId, projectId), isNull(eventProjectTasks.deletedAt)))
      .orderBy(asc(eventProjectTasks.status), asc(eventProjectTasks.position));
    return this.withAssignees(rows, projectId);
  }

  async create(
    projectId: string,
    dto: CreateEventTaskDto,
    user: AuthenticatedUser,
  ): Promise<EventTaskView> {
    await this.projects.requireProject(projectId);
    const assigneeIds = [...new Set(dto.assigneeIds ?? [])];
    await this.projects.assertCurrentMembers(assigneeIds);
    if (dto.vendorDealId) await this.assertDeadlineDeal(projectId, dto.vendorDealId, user);
    const status = dto.status ?? "TODO";
    const id = await this.db.transaction(async (tx) => {
      const position = dto.position ?? (await this.endOfColumn(tx, projectId, status));
      const [row] = await tx
        .insert(eventProjectTasks)
        .values({
          projectId,
          title: dto.title.trim(),
          description: dto.description || null,
          status,
          priority: dto.priority ?? "NONE",
          dueOffsetDays: dto.dueOffsetDays ?? null,
          isMilestone: dto.isMilestone ?? false,
          labels: cleanLabels(dto.labels),
          checklist: cleanChecklist(dto.checklist),
          position,
          vendorDealId: dto.vendorDealId ?? null,
          createdBy: user.sub,
        })
        .returning({ id: eventProjectTasks.id });
      if (assigneeIds.length > 0) {
        await tx
          .insert(eventProjectTaskAssignees)
          .values(assigneeIds.map((studentId) => ({ taskId: row.id, studentId })));
      }
      return row.id;
    });
    await this.record(user, id, "CREATE", { title: dto.title.trim() });
    return this.findOne(projectId, id);
  }

  async update(
    projectId: string,
    taskId: string,
    dto: UpdateEventTaskDto,
    user: AuthenticatedUser,
  ): Promise<EventTaskView> {
    const existing = await this.requireTask(projectId, taskId);
    const patch: Partial<typeof eventProjectTasks.$inferInsert> = { updatedAt: new Date() };
    if (dto.title !== undefined) patch.title = dto.title.trim();
    if (dto.description !== undefined) patch.description = dto.description || null;
    if (dto.priority !== undefined) patch.priority = dto.priority;
    if (dto.dueOffsetDays !== undefined) patch.dueOffsetDays = dto.dueOffsetDays;
    if (dto.isMilestone !== undefined) patch.isMilestone = dto.isMilestone;
    if (dto.labels !== undefined) patch.labels = cleanLabels(dto.labels);
    if (dto.checklist !== undefined) patch.checklist = cleanChecklist(dto.checklist);
    if (dto.position !== undefined) patch.position = dto.position;
    if (dto.status !== undefined) patch.status = dto.status;
    if (dto.documentId !== undefined) {
      if (dto.documentId) await this.documents.assertVisible(projectId, dto.documentId, user);
      patch.documentId = dto.documentId;
    }
    if (dto.vendorDealId !== undefined && dto.vendorDealId !== existing.vendorDealId) {
      if (dto.vendorDealId) await this.assertDeadlineDeal(projectId, dto.vendorDealId, user);
      patch.vendorDealId = dto.vendorDealId;
    }
    await this.assertMayClose(existing, patch);

    const current = await this.assigneeIdsOf(taskId);
    const wanted = dto.assigneeIds ? [...new Set(dto.assigneeIds)] : current;
    const added = wanted.filter((s) => !current.includes(s));
    const removed = current.filter((s) => !wanted.includes(s));
    // Only newcomers must sit in a pôle now, as for responsables.
    await this.projects.assertCurrentMembers(added);

    // A reorder inside a column changes only `position`: not worth a feed line.
    const changes: Record<string, unknown> = fieldChanges(existing, patch, [
      "title",
      "status",
      "priority",
      "dueOffsetDays",
      "isMilestone",
      "labels",
    ]);
    if (patch.description !== undefined && patch.description !== existing.description) {
      changes.description = { changed: true };
    }
    if (
      patch.checklist !== undefined &&
      JSON.stringify(patch.checklist) !== JSON.stringify(existing.checklist)
    ) {
      changes.checklist = { old: progress(existing.checklist), new: progress(patch.checklist) };
    }
    const assignees = peopleChange(
      added,
      removed,
      await this.projects.namesOf([...added, ...removed]),
    );
    if (assignees) changes.assignees = assignees;
    if (patch.documentId !== undefined && patch.documentId !== existing.documentId) {
      changes.document = { linked: patch.documentId !== null };
    }
    if (patch.vendorDealId !== undefined)
      changes.vendorDeal = { linked: patch.vendorDealId !== null };

    await this.db.transaction(async (tx) => {
      // Moved to another column without a position: it lands at the end there.
      if (
        dto.status !== undefined &&
        dto.status !== existing.status &&
        dto.position === undefined
      ) {
        patch.position = await this.endOfColumn(tx, projectId, dto.status);
      }
      await tx.update(eventProjectTasks).set(patch).where(eq(eventProjectTasks.id, taskId));
      if (removed.length > 0) {
        await tx
          .update(eventProjectTaskAssignees)
          .set({ deletedAt: new Date(), updatedAt: new Date() })
          .where(
            and(
              eq(eventProjectTaskAssignees.taskId, taskId),
              inArray(eventProjectTaskAssignees.studentId, removed),
              isNull(eventProjectTaskAssignees.deletedAt),
            ),
          );
      }
      if (added.length > 0) {
        await tx
          .insert(eventProjectTaskAssignees)
          .values(added.map((studentId) => ({ taskId, studentId })));
      }
    });
    if (Object.keys(changes).length > 0) await this.record(user, taskId, "UPDATE", changes);
    return this.findOne(projectId, taskId);
  }

  async remove(projectId: string, taskId: string, user: AuthenticatedUser): Promise<void> {
    const task = await this.requireTask(projectId, taskId);
    await this.db
      .update(eventProjectTasks)
      .set({ deletedAt: new Date(), updatedAt: new Date() })
      .where(eq(eventProjectTasks.id, taskId));
    await this.record(user, taskId, "DELETE", { title: task.title });
  }

  /** The project's deleted tasks, newest deletion first: its Corbeille. */
  async trash(
    projectId: string,
  ): Promise<{ id: string; title: string; status: string; deletedAt: Date | null }[]> {
    await this.projects.requireProject(projectId);
    return this.db
      .select({
        id: eventProjectTasks.id,
        title: eventProjectTasks.title,
        status: eventProjectTasks.status,
        deletedAt: eventProjectTasks.deletedAt,
      })
      .from(eventProjectTasks)
      .where(
        and(eq(eventProjectTasks.projectId, projectId), isNotNull(eventProjectTasks.deletedAt)),
      )
      .orderBy(desc(eventProjectTasks.deletedAt))
      .limit(200);
  }

  /** Back where it was, assignees included: deleting a task never touched them. */
  async restore(
    projectId: string,
    taskId: string,
    user: AuthenticatedUser,
  ): Promise<EventTaskView> {
    await this.projects.requireProject(projectId);
    const [row] = await this.db
      .update(eventProjectTasks)
      .set({ deletedAt: null, updatedAt: new Date() })
      .where(
        and(
          eq(eventProjectTasks.id, taskId),
          eq(eventProjectTasks.projectId, projectId),
          isNotNull(eventProjectTasks.deletedAt),
        ),
      )
      .returning({ id: eventProjectTasks.id });
    if (!row) throw new NotFoundException("Aucune tâche supprimée à restaurer.");
    await this.record(user, taskId, "UPDATE", { restored: true });
    await this.unlinkHiddenDeal(taskId);
    return this.findOne(projectId, taskId);
  }

  // ── vendor deal deadlines (GENERAL-177) ─────────────────────────────────────

  /** The live deadline tasks of these deals, by due offset. */
  async deadlinesOf(dealIds: string[]): Promise<DealDeadline[]> {
    if (dealIds.length === 0) return [];
    const rows = await this.db
      .select({
        id: eventProjectTasks.id,
        title: eventProjectTasks.title,
        status: eventProjectTasks.status,
        dueOffsetDays: eventProjectTasks.dueOffsetDays,
        vendorDealId: eventProjectTasks.vendorDealId,
      })
      .from(eventProjectTasks)
      .where(
        and(inArray(eventProjectTasks.vendorDealId, dealIds), isNull(eventProjectTasks.deletedAt)),
      )
      .orderBy(
        sql`${eventProjectTasks.dueOffsetDays} asc nulls last`,
        asc(eventProjectTasks.title),
      );
    return rows as DealDeadline[];
  }

  /**
   * A deal's deadlines go to the corbeille with it, stamped with the deal's own
   * deletion time so `restoreForDeal` brings back exactly those, not the ones
   * deleted by hand before.
   */
  async removeForDeal(dealId: string, at: Date, user: AuthenticatedUser): Promise<void> {
    const rows = await this.db
      .update(eventProjectTasks)
      .set({ deletedAt: at, updatedAt: at })
      .where(and(eq(eventProjectTasks.vendorDealId, dealId), isNull(eventProjectTasks.deletedAt)))
      .returning({ id: eventProjectTasks.id, title: eventProjectTasks.title });
    for (const t of rows) await this.record(user, t.id, "DELETE", { title: t.title });
  }

  async restoreForDeal(dealId: string, deletedAt: Date, user: AuthenticatedUser): Promise<void> {
    const rows = await this.db
      .update(eventProjectTasks)
      .set({ deletedAt: null, updatedAt: new Date() })
      .where(
        and(eq(eventProjectTasks.vendorDealId, dealId), eq(eventProjectTasks.deletedAt, deletedAt)),
      )
      .returning({ id: eventProjectTasks.id });
    for (const t of rows) await this.record(user, t.id, "UPDATE", { restored: true });
  }

  // ── regulatory checklist (GENERAL-168) ──────────────────────────────────────

  /**
   * Bring the project's checklist tasks in line with its characteristics: a
   * task for every applicable library item that never had one (deleted ones
   * included, they come back through the corbeille), and, when a characteristic
   * was unticked (`removeStale`), the not-yet-started tasks of items that no
   * longer apply are removed. Started ones stay, flagged `checklistStale`. One
   * project-level feed line, not one per task.
   */
  async syncChecklist(
    projectId: string,
    user: AuthenticatedUser,
    opts: { removeStale: boolean },
  ): Promise<{ added: number; removed: number }> {
    const project = await this.projects.requireProject(projectId);
    const [applicable, linked] = await Promise.all([
      this.checklist.applicableItems(project.characteristicIds),
      this.db
        .select({
          id: eventProjectTasks.id,
          checklistItemId: eventProjectTasks.checklistItemId,
          status: eventProjectTasks.status,
          deletedAt: eventProjectTasks.deletedAt,
        })
        .from(eventProjectTasks)
        .where(
          and(
            eq(eventProjectTasks.projectId, projectId),
            isNotNull(eventProjectTasks.checklistItemId),
          ),
        ),
    ]);
    const hasTask = new Set(linked.map((t) => t.checklistItemId));
    const missing = applicable.filter((item) => !hasTask.has(item.id));

    let added = 0;
    if (missing.length > 0) {
      added = await this.db.transaction(async (tx) => {
        const start = await this.endOfColumn(tx, projectId, "TODO");
        const rows = await tx
          .insert(eventProjectTasks)
          .values(
            missing.map((item, i) => ({
              projectId,
              title: item.title,
              description: item.instructions,
              dueOffsetDays: item.dueOffsetDays,
              labels: [CHECKLIST_LABEL],
              checklistItemId: item.id,
              position: start + i,
              createdBy: user.sub,
            })),
          )
          // A double click races here; the unique index keeps one task per item.
          .onConflictDoNothing()
          .returning({ id: eventProjectTasks.id });
        return rows.length;
      });
    }

    let removed = 0;
    if (opts.removeStale) {
      const live = linked.filter((t) => !t.deletedAt && t.status === "TODO");
      const items = await this.checklist.itemsByIds(live.map((t) => t.checklistItemId!));
      const stale = live.filter((t) => {
        const item = items.get(t.checklistItemId!);
        return item && !itemApplies(item, project.characteristicIds);
      });
      if (stale.length > 0) {
        await this.db
          .update(eventProjectTasks)
          .set({ deletedAt: new Date(), updatedAt: new Date() })
          .where(
            inArray(
              eventProjectTasks.id,
              stale.map((t) => t.id),
            ),
          );
        removed = stale.length;
      }
    }

    if (added > 0 || removed > 0) {
      await this.audit.record({
        userId: user.sub,
        entityType: PROJECT_ENTITY,
        entityId: projectId,
        action: "UPDATE",
        changes: { checklist: { added, removed } },
      });
    }
    return { added, removed };
  }

  /** How many applicable items have no task yet: what "Mettre à jour la checklist" would add. */
  async checklistStatus(projectId: string): Promise<{ missing: number }> {
    const project = await this.projects.requireProject(projectId);
    const [applicable, linked] = await Promise.all([
      this.checklist.applicableItems(project.characteristicIds),
      this.db
        .select({ checklistItemId: eventProjectTasks.checklistItemId })
        .from(eventProjectTasks)
        .where(
          and(
            eq(eventProjectTasks.projectId, projectId),
            isNotNull(eventProjectTasks.checklistItemId),
          ),
        ),
    ]);
    const hasTask = new Set(linked.map((t) => t.checklistItemId));
    return { missing: applicable.filter((item) => !hasTask.has(item.id)).length };
  }

  // ── internals ─────────────────────────────────────────────────────────────

  /** A checklist task whose item wants a document cannot be done without one linked. */
  private async assertMayClose(
    existing: EventProjectTask,
    patch: Partial<typeof eventProjectTasks.$inferInsert>,
  ): Promise<void> {
    const status = patch.status ?? existing.status;
    if (status !== "DONE" || !existing.checklistItemId) return;
    const documentId = patch.documentId !== undefined ? patch.documentId : existing.documentId;
    if (documentId) return;
    const item = (await this.checklist.itemsByIds([existing.checklistItemId])).get(
      existing.checklistItemId,
    );
    if (item?.requiresDocument) {
      throw new BadRequestException(
        "Joins le justificatif (un document du projet) avant de marquer cette tâche comme faite.",
      );
    }
  }

  /**
   * A deadline can only hang on a live deal of this project that is not
   * restricted. A deal the caller may not see is a 404, as everywhere else.
   */
  private async assertDeadlineDeal(
    projectId: string,
    dealId: string,
    user: AuthenticatedUser,
  ): Promise<void> {
    const [deal] = await this.db
      .select({ restricted: eventProjectVendorDeals.restricted })
      .from(eventProjectVendorDeals)
      .where(
        and(
          eq(eventProjectVendorDeals.id, dealId),
          eq(eventProjectVendorDeals.projectId, projectId),
          isNull(eventProjectVendorDeals.deletedAt),
        ),
      )
      .limit(1);
    if (!deal || (deal.restricted && !(await this.projects.canSeeRestricted(user, projectId)))) {
      throw new NotFoundException("Contrat introuvable.");
    }
    if (deal.restricted) {
      throw new BadRequestException(
        "Un contrat restreint ne peut pas avoir d'échéances : les tâches sont visibles de tout le BDE.",
      );
    }
  }

  /** A task restored by hand whose deal was deleted or restricted since loses the link. */
  private async unlinkHiddenDeal(taskId: string): Promise<void> {
    await this.db
      .update(eventProjectTasks)
      .set({ vendorDealId: null })
      .where(
        and(
          eq(eventProjectTasks.id, taskId),
          inArray(
            eventProjectTasks.vendorDealId,
            this.db
              .select({ id: eventProjectVendorDeals.id })
              .from(eventProjectVendorDeals)
              .where(
                or(
                  isNotNull(eventProjectVendorDeals.deletedAt),
                  eq(eventProjectVendorDeals.restricted, true),
                ),
              ),
          ),
        ),
      );
  }

  private async record(
    user: AuthenticatedUser,
    taskId: string,
    action: AuditAction,
    changes: Record<string, unknown>,
  ): Promise<void> {
    await this.audit.record({
      userId: user.sub,
      entityType: TASK_ENTITY,
      entityId: taskId,
      action,
      changes,
    });
  }

  private async findOne(projectId: string, taskId: string): Promise<EventTaskView> {
    const [view] = await this.withAssignees([await this.requireTask(projectId, taskId)], projectId);
    return view;
  }

  private async requireTask(projectId: string, taskId: string): Promise<EventProjectTask> {
    const [row] = await this.db
      .select()
      .from(eventProjectTasks)
      .where(
        and(
          eq(eventProjectTasks.id, taskId),
          eq(eventProjectTasks.projectId, projectId),
          isNull(eventProjectTasks.deletedAt),
        ),
      )
      .limit(1);
    if (!row) throw new NotFoundException("Tâche introuvable.");
    return row;
  }

  private async endOfColumn(
    tx: Database,
    projectId: string,
    status: EventTaskStatus,
  ): Promise<number> {
    const [{ max }] = await tx
      .select({ max: sql<number | null>`max(${eventProjectTasks.position})` })
      .from(eventProjectTasks)
      .where(
        and(
          eq(eventProjectTasks.projectId, projectId),
          eq(eventProjectTasks.status, status),
          isNull(eventProjectTasks.deletedAt),
        ),
      );
    return (max ?? 0) + 1;
  }

  private async assigneeIdsOf(taskId: string): Promise<string[]> {
    const rows = await this.db
      .select({ studentId: eventProjectTaskAssignees.studentId })
      .from(eventProjectTaskAssignees)
      .where(
        and(
          eq(eventProjectTaskAssignees.taskId, taskId),
          isNull(eventProjectTaskAssignees.deletedAt),
        ),
      );
    return rows.map((r) => r.studentId);
  }

  private async withAssignees(
    rows: EventProjectTask[],
    projectId: string,
  ): Promise<EventTaskView[]> {
    if (rows.length === 0) return [];
    const itemIds = rows.map((r) => r.checklistItemId).filter((id): id is string => !!id);
    const [project, items] = await Promise.all([
      itemIds.length > 0 ? this.projects.requireProject(projectId) : null,
      this.checklist.itemsByIds(itemIds),
    ]);
    const people = await this.db
      .select({
        taskId: eventProjectTaskAssignees.taskId,
        id: students.id,
        firstName: students.firstName,
        lastName: students.lastName,
      })
      .from(eventProjectTaskAssignees)
      .innerJoin(students, eq(students.id, eventProjectTaskAssignees.studentId))
      .where(
        and(
          inArray(
            eventProjectTaskAssignees.taskId,
            rows.map((r) => r.id),
          ),
          isNull(eventProjectTaskAssignees.deletedAt),
        ),
      )
      .orderBy(students.lastName, students.firstName);
    const dealIds = [
      ...new Set(rows.map((r) => r.vendorDealId).filter((id): id is string => !!id)),
    ];
    // A restricted or deleted deal is never named on a task, whatever the link says.
    const deals =
      dealIds.length === 0
        ? []
        : await this.db
            .select({
              id: eventProjectVendorDeals.id,
              vendorName: eventVendors.name,
              service: eventProjectVendorDeals.service,
            })
            .from(eventProjectVendorDeals)
            .innerJoin(eventVendors, eq(eventVendors.id, eventProjectVendorDeals.vendorId))
            .where(
              and(
                inArray(eventProjectVendorDeals.id, dealIds),
                isNull(eventProjectVendorDeals.deletedAt),
                eq(eventProjectVendorDeals.restricted, false),
              ),
            );
    const dealOf = new Map(deals.map((d) => [d.id, d]));
    return rows.map(({ deletedAt: _d, createdBy: _c, ...task }) => {
      const item = task.checklistItemId ? items.get(task.checklistItemId) : undefined;
      return {
        ...task,
        vendorDeal: (task.vendorDealId && dealOf.get(task.vendorDealId)) || null,
        checklistStale: !!item && !!project && !itemApplies(item, project.characteristicIds),
        requiresDocument: item?.requiresDocument ?? false,
        assignees: people
          .filter((p) => p.taskId === task.id)
          .map(({ id, firstName, lastName }) => ({ id, firstName, lastName })),
      };
    });
  }
}

/** Trimmed, blanks dropped, case-insensitive duplicates dropped (first spelling wins). */
export function cleanLabels(labels: string[] | undefined): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of labels ?? []) {
    const label = raw.trim();
    if (!label || seen.has(label.toLowerCase())) continue;
    seen.add(label.toLowerCase());
    out.push(label);
  }
  return out;
}

function cleanChecklist(items: EventTaskChecklistItem[] | undefined): EventTaskChecklistItem[] {
  return (items ?? [])
    .map(({ id, text, done }) => ({ id, text: text.trim(), done }))
    .filter((i) => i.text);
}

function progress(items: EventTaskChecklistItem[]): { done: number; total: number } {
  return { done: items.filter((i) => i.done).length, total: items.length };
}
