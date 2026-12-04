import { BadRequestException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { and, asc, desc, eq, isNotNull, isNull } from "drizzle-orm";
import { DATABASE_CONNECTION, type Database } from "@common/database/database.module";
import type { AuthenticatedUser } from "@common/auth/types";
import { AuditService, type AuditAction } from "@common/audit/audit.service";
import { students } from "@modules/students/entities/student.schema";
import { eventProjectBlocks, type EventProjectBlock } from "../entities/event-project-block.schema";
import { CreateProjectBlockDto, UpdateProjectBlockDto } from "../dto/event-project-block.dto";
import { EventProjectsService, type ProjectPerson } from "./event-projects.service";
import { BLOCK_ENTITY, fieldChanges } from "./project-activity";

export interface ProjectBlockView extends Omit<EventProjectBlock, "deletedAt" | "createdBy"> {
  lead: ProjectPerson | null;
}

/**
 * Owns `event_project_blocks` (GENERAL-169): the hourly planning of an event
 * project. Same access as the project (the controller's groups). Writes its own
 * activity rows, with only the fields that changed, like tasks and documents.
 */
@Injectable()
export class EventProjectBlocksService {
  constructor(
    @Inject(DATABASE_CONNECTION) private readonly db: Database,
    private readonly projects: EventProjectsService,
    private readonly audit: AuditService,
  ) {}

  async list(projectId: string): Promise<ProjectBlockView[]> {
    await this.projects.requireProject(projectId);
    const rows = await this.db
      .select({ block: eventProjectBlocks, lead: students })
      .from(eventProjectBlocks)
      .leftJoin(students, eq(students.id, eventProjectBlocks.leadStudentId))
      .where(and(eq(eventProjectBlocks.projectId, projectId), isNull(eventProjectBlocks.deletedAt)))
      .orderBy(asc(eventProjectBlocks.startsAt), asc(eventProjectBlocks.endsAt));
    return rows.map(({ block, lead }) => view(block, lead));
  }

  async create(
    projectId: string,
    dto: CreateProjectBlockDto,
    user: AuthenticatedUser,
  ): Promise<ProjectBlockView> {
    await this.projects.requireProject(projectId);
    assertRange(dto.startsAt, dto.endsAt);
    if (dto.leadStudentId) await this.projects.assertCurrentMembers([dto.leadStudentId]);
    const [row] = await this.db
      .insert(eventProjectBlocks)
      .values({
        projectId,
        title: dto.title.trim(),
        startsAt: new Date(dto.startsAt),
        endsAt: new Date(dto.endsAt),
        location: dto.location?.trim() || null,
        leadStudentId: dto.leadStudentId ?? null,
        notes: dto.notes?.trim() || null,
        createdBy: user.sub,
      })
      .returning({ id: eventProjectBlocks.id });
    await this.record(user, row.id, "CREATE", { title: dto.title.trim() });
    return this.findOne(projectId, row.id);
  }

  async update(
    projectId: string,
    blockId: string,
    dto: UpdateProjectBlockDto,
    user: AuthenticatedUser,
  ): Promise<ProjectBlockView> {
    const existing = await this.requireBlock(projectId, blockId);
    assertRange(
      dto.startsAt ?? existing.startsAt.toISOString(),
      dto.endsAt ?? existing.endsAt.toISOString(),
    );
    const patch: Partial<typeof eventProjectBlocks.$inferInsert> = { updatedAt: new Date() };
    if (dto.title !== undefined) patch.title = dto.title.trim();
    if (dto.startsAt !== undefined) patch.startsAt = new Date(dto.startsAt);
    if (dto.endsAt !== undefined) patch.endsAt = new Date(dto.endsAt);
    if (dto.location !== undefined) patch.location = dto.location?.trim() || null;
    if (dto.notes !== undefined) patch.notes = dto.notes?.trim() || null;
    if (dto.leadStudentId !== undefined && dto.leadStudentId !== existing.leadStudentId) {
      // Only a newly named lead must sit in a pôle now, as for responsables.
      if (dto.leadStudentId) await this.projects.assertCurrentMembers([dto.leadStudentId]);
      patch.leadStudentId = dto.leadStudentId;
    }
    const changes: Record<string, unknown> = fieldChanges(existing, patch, [
      "title",
      "startsAt",
      "endsAt",
      "location",
    ]);
    if (patch.notes !== undefined && patch.notes !== existing.notes)
      changes.notes = { changed: true };
    if (patch.leadStudentId !== undefined) {
      const names = await this.projects.namesOf(
        [existing.leadStudentId, patch.leadStudentId].filter((id): id is string => !!id),
      );
      changes.lead = {
        old: existing.leadStudentId ? (names.get(existing.leadStudentId) ?? null) : null,
        new: patch.leadStudentId ? (names.get(patch.leadStudentId) ?? null) : null,
      };
    }
    await this.db.update(eventProjectBlocks).set(patch).where(eq(eventProjectBlocks.id, blockId));
    if (Object.keys(changes).length > 0) await this.record(user, blockId, "UPDATE", changes);
    return this.findOne(projectId, blockId);
  }

  async remove(projectId: string, blockId: string, user: AuthenticatedUser): Promise<void> {
    const block = await this.requireBlock(projectId, blockId);
    await this.db
      .update(eventProjectBlocks)
      .set({ deletedAt: new Date(), updatedAt: new Date() })
      .where(eq(eventProjectBlocks.id, blockId));
    await this.record(user, blockId, "DELETE", { title: block.title });
  }

  async trash(projectId: string): Promise<{ id: string; title: string; deletedAt: Date | null }[]> {
    await this.projects.requireProject(projectId);
    return this.db
      .select({
        id: eventProjectBlocks.id,
        title: eventProjectBlocks.title,
        deletedAt: eventProjectBlocks.deletedAt,
      })
      .from(eventProjectBlocks)
      .where(
        and(eq(eventProjectBlocks.projectId, projectId), isNotNull(eventProjectBlocks.deletedAt)),
      )
      .orderBy(desc(eventProjectBlocks.deletedAt))
      .limit(200);
  }

  async restore(
    projectId: string,
    blockId: string,
    user: AuthenticatedUser,
  ): Promise<ProjectBlockView> {
    await this.projects.requireProject(projectId);
    const [row] = await this.db
      .update(eventProjectBlocks)
      .set({ deletedAt: null, updatedAt: new Date() })
      .where(
        and(
          eq(eventProjectBlocks.id, blockId),
          eq(eventProjectBlocks.projectId, projectId),
          isNotNull(eventProjectBlocks.deletedAt),
        ),
      )
      .returning({ id: eventProjectBlocks.id });
    if (!row) throw new NotFoundException("Aucun créneau supprimé à restaurer.");
    await this.record(user, blockId, "UPDATE", { restored: true });
    return this.findOne(projectId, blockId);
  }

  // ── internals ─────────────────────────────────────────────────────────────

  private async findOne(projectId: string, blockId: string): Promise<ProjectBlockView> {
    const [row] = await this.db
      .select({ block: eventProjectBlocks, lead: students })
      .from(eventProjectBlocks)
      .leftJoin(students, eq(students.id, eventProjectBlocks.leadStudentId))
      .where(
        and(
          eq(eventProjectBlocks.id, blockId),
          eq(eventProjectBlocks.projectId, projectId),
          isNull(eventProjectBlocks.deletedAt),
        ),
      )
      .limit(1);
    if (!row) throw new NotFoundException("Créneau introuvable.");
    return view(row.block, row.lead);
  }

  /** Only through its own project's id, so one project cannot reach another's planning. */
  private async requireBlock(projectId: string, blockId: string): Promise<EventProjectBlock> {
    const [row] = await this.db
      .select()
      .from(eventProjectBlocks)
      .where(
        and(
          eq(eventProjectBlocks.id, blockId),
          eq(eventProjectBlocks.projectId, projectId),
          isNull(eventProjectBlocks.deletedAt),
        ),
      )
      .limit(1);
    if (!row) throw new NotFoundException("Créneau introuvable.");
    return row;
  }

  private async record(
    user: AuthenticatedUser,
    blockId: string,
    action: AuditAction,
    changes: Record<string, unknown>,
  ): Promise<void> {
    await this.audit.record({
      userId: user.sub,
      entityType: BLOCK_ENTITY,
      entityId: blockId,
      action,
      changes,
    });
  }
}

function view(
  block: EventProjectBlock,
  lead: { id: string; firstName: string; lastName: string } | null,
): ProjectBlockView {
  const { deletedAt: _d, createdBy: _c, ...rest } = block;
  return {
    ...rest,
    lead: lead ? { id: lead.id, firstName: lead.firstName, lastName: lead.lastName } : null,
  };
}

function assertRange(startsAt: string, endsAt: string): void {
  if (new Date(endsAt) <= new Date(startsAt)) {
    throw new BadRequestException("La fin du créneau doit être après son début.");
  }
}
