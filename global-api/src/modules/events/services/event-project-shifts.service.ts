import { BadRequestException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { and, asc, desc, eq, inArray, isNotNull, isNull } from "drizzle-orm";
import { DATABASE_CONNECTION, type Database } from "@common/database/database.module";
import type { AuthenticatedUser } from "@common/auth/types";
import { AuditService, type AuditAction } from "@common/audit/audit.service";
import { students } from "@modules/students/entities/student.schema";
import {
  eventProjectShiftAssignees,
  eventProjectShifts,
  type EventProjectShift,
} from "../entities/event-project-shift.schema";
import { eventProjects, type EventProject } from "../entities/event-project.schema";
import { CreateProjectShiftDto, UpdateProjectShiftDto } from "../dto/event-project-shift.dto";
import { EventProjectsService, type ProjectPerson } from "./event-projects.service";
import { fieldChanges, peopleChange, SHIFT_ENTITY } from "./project-activity";

/** A shift the caller is on, from any project (GENERAL-175). */
export interface MyShiftView extends Pick<
  EventProjectShift,
  "id" | "role" | "startsAt" | "endsAt" | "location"
> {
  project: Pick<EventProject, "id" | "title">;
}

export interface ProjectShiftView extends Omit<EventProjectShift, "deletedAt" | "createdBy"> {
  assignees: ProjectPerson[];
}

/**
 * Owns `event_project_shifts` and their assignees (GENERAL-170): who staffs the
 * event, when and as what. Same access as the project. Coverage (assigned
 * against `needed`) and a person's overlapping shifts are read from the list;
 * neither is stored, so they can never disagree with it.
 */
@Injectable()
export class EventProjectShiftsService {
  constructor(
    @Inject(DATABASE_CONNECTION) private readonly db: Database,
    private readonly projects: EventProjectsService,
    private readonly audit: AuditService,
  ) {}

  /** Every live shift the caller is on, for their calendar. */
  async mine(user: AuthenticatedUser): Promise<MyShiftView[]> {
    const studentId = await this.projects.myStudentId(user);
    if (!studentId) return [];
    return this.db
      .select({
        id: eventProjectShifts.id,
        role: eventProjectShifts.role,
        startsAt: eventProjectShifts.startsAt,
        endsAt: eventProjectShifts.endsAt,
        location: eventProjectShifts.location,
        project: { id: eventProjects.id, title: eventProjects.title },
      })
      .from(eventProjectShiftAssignees)
      .innerJoin(eventProjectShifts, eq(eventProjectShifts.id, eventProjectShiftAssignees.shiftId))
      .innerJoin(eventProjects, eq(eventProjects.id, eventProjectShifts.projectId))
      .where(
        and(
          eq(eventProjectShiftAssignees.studentId, studentId),
          isNull(eventProjectShiftAssignees.deletedAt),
          isNull(eventProjectShifts.deletedAt),
          isNull(eventProjects.deletedAt),
        ),
      )
      .orderBy(asc(eventProjectShifts.startsAt));
  }

  async list(projectId: string): Promise<ProjectShiftView[]> {
    await this.projects.requireProject(projectId);
    const rows = await this.db
      .select()
      .from(eventProjectShifts)
      .where(and(eq(eventProjectShifts.projectId, projectId), isNull(eventProjectShifts.deletedAt)))
      .orderBy(asc(eventProjectShifts.startsAt), asc(eventProjectShifts.role));
    return this.withAssignees(rows);
  }

  /** Roles already used in any project, for the form's suggestions. */
  async roles(): Promise<string[]> {
    const rows = await this.db
      .selectDistinct({ role: eventProjectShifts.role })
      .from(eventProjectShifts)
      .where(isNull(eventProjectShifts.deletedAt))
      .orderBy(eventProjectShifts.role);
    return rows.map((r) => r.role);
  }

  async create(
    projectId: string,
    dto: CreateProjectShiftDto,
    user: AuthenticatedUser,
  ): Promise<ProjectShiftView> {
    await this.projects.requireProject(projectId);
    assertRange(dto.startsAt, dto.endsAt);
    const assigneeIds = [...new Set(dto.assigneeIds ?? [])];
    await this.projects.assertCurrentMembers(assigneeIds);
    const id = await this.db.transaction(async (tx) => {
      const [row] = await tx
        .insert(eventProjectShifts)
        .values({
          projectId,
          role: dto.role.trim(),
          startsAt: new Date(dto.startsAt),
          endsAt: new Date(dto.endsAt),
          needed: dto.needed ?? 1,
          location: dto.location?.trim() || null,
          notes: dto.notes?.trim() || null,
          createdBy: user.sub,
        })
        .returning({ id: eventProjectShifts.id });
      if (assigneeIds.length > 0) {
        await tx
          .insert(eventProjectShiftAssignees)
          .values(assigneeIds.map((studentId) => ({ shiftId: row.id, studentId })));
      }
      return row.id;
    });
    await this.record(user, id, "CREATE", { title: dto.role.trim() });
    return this.findOne(projectId, id);
  }

  async update(
    projectId: string,
    shiftId: string,
    dto: UpdateProjectShiftDto,
    user: AuthenticatedUser,
  ): Promise<ProjectShiftView> {
    const existing = await this.requireShift(projectId, shiftId);
    assertRange(
      dto.startsAt ?? existing.startsAt.toISOString(),
      dto.endsAt ?? existing.endsAt.toISOString(),
    );
    const patch: Partial<typeof eventProjectShifts.$inferInsert> = { updatedAt: new Date() };
    if (dto.role !== undefined) patch.role = dto.role.trim();
    if (dto.startsAt !== undefined) patch.startsAt = new Date(dto.startsAt);
    if (dto.endsAt !== undefined) patch.endsAt = new Date(dto.endsAt);
    if (dto.needed !== undefined) patch.needed = dto.needed;
    if (dto.location !== undefined) patch.location = dto.location?.trim() || null;
    if (dto.notes !== undefined) patch.notes = dto.notes?.trim() || null;

    const current = await this.assigneeIdsOf(shiftId);
    const wanted = dto.assigneeIds ? [...new Set(dto.assigneeIds)] : current;
    const added = wanted.filter((s) => !current.includes(s));
    const removed = current.filter((s) => !wanted.includes(s));
    // Only newcomers must sit in a pôle now, as for responsables and tasks.
    await this.projects.assertCurrentMembers(added);

    const changes: Record<string, unknown> = fieldChanges(existing, patch, [
      "role",
      "startsAt",
      "endsAt",
      "needed",
      "location",
    ]);
    if (patch.notes !== undefined && patch.notes !== existing.notes)
      changes.notes = { changed: true };
    const people = peopleChange(
      added,
      removed,
      await this.projects.namesOf([...added, ...removed]),
    );
    if (people) changes.assignees = people;

    await this.db.transaction(async (tx) => {
      await tx.update(eventProjectShifts).set(patch).where(eq(eventProjectShifts.id, shiftId));
      if (removed.length > 0) {
        await tx
          .update(eventProjectShiftAssignees)
          .set({ deletedAt: new Date(), updatedAt: new Date() })
          .where(
            and(
              eq(eventProjectShiftAssignees.shiftId, shiftId),
              inArray(eventProjectShiftAssignees.studentId, removed),
              isNull(eventProjectShiftAssignees.deletedAt),
            ),
          );
      }
      if (added.length > 0) {
        await tx
          .insert(eventProjectShiftAssignees)
          .values(added.map((studentId) => ({ shiftId, studentId })));
      }
    });
    if (Object.keys(changes).length > 0) await this.record(user, shiftId, "UPDATE", changes);
    return this.findOne(projectId, shiftId);
  }

  async remove(projectId: string, shiftId: string, user: AuthenticatedUser): Promise<void> {
    const shift = await this.requireShift(projectId, shiftId);
    await this.db
      .update(eventProjectShifts)
      .set({ deletedAt: new Date(), updatedAt: new Date() })
      .where(eq(eventProjectShifts.id, shiftId));
    await this.record(user, shiftId, "DELETE", { title: shift.role });
  }

  async trash(projectId: string): Promise<{ id: string; title: string; deletedAt: Date | null }[]> {
    await this.projects.requireProject(projectId);
    return this.db
      .select({
        id: eventProjectShifts.id,
        title: eventProjectShifts.role,
        deletedAt: eventProjectShifts.deletedAt,
      })
      .from(eventProjectShifts)
      .where(
        and(eq(eventProjectShifts.projectId, projectId), isNotNull(eventProjectShifts.deletedAt)),
      )
      .orderBy(desc(eventProjectShifts.deletedAt))
      .limit(200);
  }

  /** Back with its people: deleting a shift never touched its assignees. */
  async restore(
    projectId: string,
    shiftId: string,
    user: AuthenticatedUser,
  ): Promise<ProjectShiftView> {
    await this.projects.requireProject(projectId);
    const [row] = await this.db
      .update(eventProjectShifts)
      .set({ deletedAt: null, updatedAt: new Date() })
      .where(
        and(
          eq(eventProjectShifts.id, shiftId),
          eq(eventProjectShifts.projectId, projectId),
          isNotNull(eventProjectShifts.deletedAt),
        ),
      )
      .returning({ id: eventProjectShifts.id });
    if (!row) throw new NotFoundException("Aucun créneau de staff supprimé à restaurer.");
    await this.record(user, shiftId, "UPDATE", { restored: true });
    return this.findOne(projectId, shiftId);
  }

  // ── internals ─────────────────────────────────────────────────────────────

  private async findOne(projectId: string, shiftId: string): Promise<ProjectShiftView> {
    const [view] = await this.withAssignees([await this.requireShift(projectId, shiftId)]);
    return view;
  }

  /** Only through its own project's id, so one project cannot reach another's staffing. */
  private async requireShift(projectId: string, shiftId: string): Promise<EventProjectShift> {
    const [row] = await this.db
      .select()
      .from(eventProjectShifts)
      .where(
        and(
          eq(eventProjectShifts.id, shiftId),
          eq(eventProjectShifts.projectId, projectId),
          isNull(eventProjectShifts.deletedAt),
        ),
      )
      .limit(1);
    if (!row) throw new NotFoundException("Créneau de staff introuvable.");
    return row;
  }

  private async assigneeIdsOf(shiftId: string): Promise<string[]> {
    const rows = await this.db
      .select({ studentId: eventProjectShiftAssignees.studentId })
      .from(eventProjectShiftAssignees)
      .where(
        and(
          eq(eventProjectShiftAssignees.shiftId, shiftId),
          isNull(eventProjectShiftAssignees.deletedAt),
        ),
      );
    return rows.map((r) => r.studentId);
  }

  private async withAssignees(rows: EventProjectShift[]): Promise<ProjectShiftView[]> {
    if (rows.length === 0) return [];
    const people = await this.db
      .select({
        shiftId: eventProjectShiftAssignees.shiftId,
        id: students.id,
        firstName: students.firstName,
        lastName: students.lastName,
      })
      .from(eventProjectShiftAssignees)
      .innerJoin(students, eq(students.id, eventProjectShiftAssignees.studentId))
      .where(
        and(
          inArray(
            eventProjectShiftAssignees.shiftId,
            rows.map((r) => r.id),
          ),
          isNull(eventProjectShiftAssignees.deletedAt),
        ),
      )
      .orderBy(students.lastName, students.firstName);
    return rows.map(({ deletedAt: _d, createdBy: _c, ...shift }) => ({
      ...shift,
      assignees: people
        .filter((p) => p.shiftId === shift.id)
        .map(({ id, firstName, lastName }) => ({ id, firstName, lastName })),
    }));
  }

  private async record(
    user: AuthenticatedUser,
    shiftId: string,
    action: AuditAction,
    changes: Record<string, unknown>,
  ): Promise<void> {
    await this.audit.record({
      userId: user.sub,
      entityType: SHIFT_ENTITY,
      entityId: shiftId,
      action,
      changes,
    });
  }
}

function assertRange(startsAt: string, endsAt: string): void {
  if (new Date(endsAt) <= new Date(startsAt)) {
    throw new BadRequestException("La fin du créneau doit être après son début.");
  }
}
