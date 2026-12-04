import { randomUUID } from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import { and, desc, eq, inArray, isNull, sql, type SQL } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { DATABASE_CONNECTION, type Database } from "@common/database/database.module";
import type { AuthenticatedUser } from "@common/auth/types";
import { AuditService } from "@common/audit/audit.service";
import { FilesService } from "@common/files/files.service";
import type { EventProject } from "../entities/event-project.schema";
import { eventProjectTasks } from "../entities/event-project-task.schema";
import {
  eventProjectDocuments,
  eventProjectDocumentVersions,
} from "../entities/event-project-document.schema";
import { eventProjectBlocks } from "../entities/event-project-block.schema";
import { eventProjectShifts } from "../entities/event-project-shift.schema";
import { eventProjectVendorDeals, eventVendors } from "../entities/event-vendor.schema";
import { eventProjectBudgetLines } from "../entities/event-project-budget.schema";
import { CreateEventProjectDto } from "../dto/event-project.dto";
import { EventProjectsService, type EventProjectDetail } from "./event-projects.service";
import { EventProjectTasksService } from "./event-project-tasks.service";
import { EventChecklistService } from "./event-checklist.service";
import { PROJECT_ENTITY } from "./project-activity";

type DocumentCopy = typeof eventProjectDocuments.$inferInsert & {
  versions: (typeof eventProjectDocumentVersions.$inferInsert)[];
};

/** What one copy carried over, for the new project's feed. */
export interface CopyCounts {
  tasks: number;
  documents: number;
  blocks: number;
  shifts: number;
  deals: number;
  budgetLines: number;
}

/**
 * Starts a new edition from a past project (GENERAL-173), so one mandate hands
 * over to the next. Carries the work, never the people or the results:
 *
 * - tasks back to À faire, unassigned, J-x offsets kept (they resolve against
 *   the new start by themselves); checklist tasks are not copied, the sync
 *   rebuilds them from today's library and the characteristics;
 * - planning blocks and shifts moved to the same day offset and wall-clock time
 *   from the new start, without their lead or people; not copied when either
 *   edition has no start date, since there is nothing to move them by;
 * - documents with their content or latest file, as fresh copies on disk;
 * - vendor deals back to Devis demandé, without amounts, contract or notes,
 *   their deadline tasks still linked to them;
 * - the planned budget lines.
 *
 * Never: app events, registrations, assignees, responsables, the feed, deleted
 * rows, and restricted documents or deals the caller cannot see on the source.
 */
@Injectable()
export class EventProjectCopyService {
  constructor(
    @Inject(DATABASE_CONNECTION) private readonly db: Database,
    private readonly projects: EventProjectsService,
    private readonly tasks: EventProjectTasksService,
    private readonly checklist: EventChecklistService,
    private readonly files: FilesService,
    private readonly audit: AuditService,
  ) {}

  async copy(
    sourceId: string,
    dto: CreateEventProjectDto,
    user: AuthenticatedUser,
  ): Promise<EventProjectDetail> {
    const source = await this.projects.requireProject(sourceId);
    const canSeeRestricted = await this.projects.canSeeRestricted(user, sourceId);
    // A characteristic deleted since the source edition cannot be ticked again.
    const live = new Set((await this.checklist.listCharacteristics()).map((c) => c.id));
    // A new edition starts from a name: what the body leaves out comes from the
    // source, except a type deleted since.
    const liveTypes = new Set((await this.projects.listTypes()).map((t) => t.id));
    const project = await this.projects.create(
      {
        ...dto,
        typeId:
          dto.typeId ?? (source.typeId && liveTypes.has(source.typeId) ? source.typeId : undefined),
        location: dto.location === undefined ? source.location : dto.location,
        description: dto.description === undefined ? source.description : dto.description,
        characteristicIds:
          dto.characteristicIds ?? source.characteristicIds.filter((id) => live.has(id)),
      },
      user,
      sourceId,
    );
    const counts = await this.copyContent(source, project, canSeeRestricted, user);
    await this.audit.record({
      userId: user.sub,
      entityType: PROJECT_ENTITY,
      entityId: project.id,
      action: "UPDATE",
      changes: { copiedFrom: { id: source.id, title: source.title, ...counts } },
    });
    await this.tasks.syncChecklist(project.id, user, { removeStale: false });
    return this.projects.findById(project.id);
  }

  private async copyContent(
    source: EventProject,
    target: Pick<EventProjectDetail, "id" | "startsAt">,
    canSeeRestricted: boolean,
    user: AuthenticatedUser,
  ): Promise<CopyCounts> {
    const visible = (restricted: AnyPgColumn): SQL | undefined =>
      canSeeRestricted ? undefined : eq(restricted, false);
    const { startsAt: oldStart } = source;
    const { startsAt: newStart } = target;
    const planned = oldStart !== null && newStart !== null;
    const shift = (column: AnyPgColumn<{ data: Date }>) =>
      shiftedTimestamp(column, oldStart!, newStart!);

    const [tasks, blocks, shifts, deals, budgetLines] = await Promise.all([
      this.db
        .select()
        .from(eventProjectTasks)
        .where(
          and(
            eq(eventProjectTasks.projectId, source.id),
            isNull(eventProjectTasks.deletedAt),
            isNull(eventProjectTasks.checklistItemId),
          ),
        ),
      !planned
        ? []
        : this.db
            .select({
              title: eventProjectBlocks.title,
              startsAt: shift(eventProjectBlocks.startsAt),
              endsAt: shift(eventProjectBlocks.endsAt),
              location: eventProjectBlocks.location,
              notes: eventProjectBlocks.notes,
            })
            .from(eventProjectBlocks)
            .where(
              and(
                eq(eventProjectBlocks.projectId, source.id),
                isNull(eventProjectBlocks.deletedAt),
              ),
            ),
      !planned
        ? []
        : this.db
            .select({
              role: eventProjectShifts.role,
              startsAt: shift(eventProjectShifts.startsAt),
              endsAt: shift(eventProjectShifts.endsAt),
              needed: eventProjectShifts.needed,
              location: eventProjectShifts.location,
              notes: eventProjectShifts.notes,
            })
            .from(eventProjectShifts)
            .where(
              and(
                eq(eventProjectShifts.projectId, source.id),
                isNull(eventProjectShifts.deletedAt),
              ),
            ),
      this.db
        .select({
          id: eventProjectVendorDeals.id,
          vendorId: eventProjectVendorDeals.vendorId,
          service: eventProjectVendorDeals.service,
          restricted: eventProjectVendorDeals.restricted,
        })
        .from(eventProjectVendorDeals)
        .innerJoin(eventVendors, eq(eventVendors.id, eventProjectVendorDeals.vendorId))
        .where(
          and(
            eq(eventProjectVendorDeals.projectId, source.id),
            isNull(eventProjectVendorDeals.deletedAt),
            isNull(eventVendors.deletedAt),
            visible(eventProjectVendorDeals.restricted),
          ),
        ),
      this.db
        .select()
        .from(eventProjectBudgetLines)
        .where(
          and(
            eq(eventProjectBudgetLines.projectId, source.id),
            isNull(eventProjectBudgetLines.deletedAt),
          ),
        ),
    ]);
    const documents = await this.copyDocuments(source.id, target.id, canSeeRestricted, user);
    // Deadline tasks follow their deal into the new edition (GENERAL-177); a
    // deal left behind leaves its tasks unlinked.
    const dealCopy = new Map(deals.map((d) => [d.id, randomUUID()]));

    await this.db.transaction(async (tx) => {
      const projectId = target.id;
      const createdBy = user.sub;
      if (deals.length > 0) {
        await tx
          .insert(eventProjectVendorDeals)
          .values(deals.map((d) => ({ ...d, id: dealCopy.get(d.id)!, projectId, createdBy })));
      }
      if (tasks.length > 0) {
        await tx.insert(eventProjectTasks).values(
          tasks.map((t) => ({
            projectId,
            title: t.title,
            description: t.description,
            priority: t.priority,
            dueOffsetDays: t.dueOffsetDays,
            isMilestone: t.isMilestone,
            labels: t.labels,
            checklist: t.checklist.map((item) => ({ ...item, done: false })),
            position: t.position,
            vendorDealId: (t.vendorDealId && dealCopy.get(t.vendorDealId)) || null,
            createdBy,
          })),
        );
      }
      if (blocks.length > 0) {
        await tx
          .insert(eventProjectBlocks)
          .values(blocks.map((b) => ({ ...b, projectId, createdBy })));
      }
      if (shifts.length > 0) {
        await tx
          .insert(eventProjectShifts)
          .values(shifts.map((s) => ({ ...s, projectId, createdBy })));
      }
      if (budgetLines.length > 0) {
        await tx.insert(eventProjectBudgetLines).values(
          budgetLines.map((l) => ({
            projectId,
            label: l.label,
            category: l.category,
            direction: l.direction,
            amount: l.amount,
            notes: l.notes,
            sortOrder: l.sortOrder,
            createdBy,
          })),
        );
      }
      for (const { versions, ...doc } of documents) {
        await tx.insert(eventProjectDocuments).values(doc);
        if (versions.length > 0) await tx.insert(eventProjectDocumentVersions).values(versions);
      }
    });

    return {
      tasks: tasks.length,
      documents: documents.length,
      blocks: blocks.length,
      shifts: shifts.length,
      deals: deals.length,
      budgetLines: budgetLines.length,
    };
  }

  /**
   * The rows to insert for the source's documents, their files already copied
   * on disk. A written document's images are copied into the new document's
   * folder and its content points at them, so they outlive the source. A file
   * that cannot be copied leaves that image pointing at the source, or skips
   * that file's document: a half-copied edition beats a refused one.
   */
  private async copyDocuments(
    sourceId: string,
    targetId: string,
    canSeeRestricted: boolean,
    user: AuthenticatedUser,
  ): Promise<DocumentCopy[]> {
    const docs = await this.db
      .select()
      .from(eventProjectDocuments)
      .where(
        and(
          eq(eventProjectDocuments.projectId, sourceId),
          isNull(eventProjectDocuments.deletedAt),
          canSeeRestricted ? undefined : eq(eventProjectDocuments.restricted, false),
        ),
      );
    const files = docs.filter((d) => d.kind === "FILE").map((d) => d.id);
    const versions =
      files.length === 0
        ? []
        : await this.db
            .select()
            .from(eventProjectDocumentVersions)
            .where(inArray(eventProjectDocumentVersions.documentId, files))
            .orderBy(desc(eventProjectDocumentVersions.version));

    const out: DocumentCopy[] = [];
    for (const doc of docs) {
      const id = randomUUID();
      const base = {
        id,
        projectId: targetId,
        title: doc.title,
        category: doc.category,
        description: doc.description,
        restricted: doc.restricted,
        kind: doc.kind,
        createdBy: user.sub,
      };
      if (doc.kind === "WRITTEN") {
        out.push({
          ...base,
          content:
            doc.content && (await this.copyImages(doc.content, sourceId, doc.id, targetId, id)),
          revision: 1,
          contentUpdatedBy: user.sub,
          contentUpdatedAt: new Date(),
          versions: [],
        });
        continue;
      }
      const latest = versions.find((v) => v.documentId === doc.id);
      if (!latest) continue;
      const stored = await this.files
        .copyFile(`event-projects/${targetId}`, {
          relativePath: latest.filePath,
          originalName: latest.filename,
          mimeType: latest.mimeType,
        })
        .catch(() => null);
      if (!stored) continue;
      out.push({
        ...base,
        versions: [
          {
            documentId: id,
            version: 1,
            filename: latest.filename,
            mimeType: latest.mimeType,
            filePath: stored.relativePath,
            fileSize: stored.size,
            note: "Fichier repris de l'édition précédente.",
            uploadedBy: user.sub,
          },
        ],
      });
    }
    return out;
  }

  private async copyImages<T>(
    content: T,
    sourceId: string,
    sourceDocId: string,
    targetId: string,
    targetDocId: string,
  ): Promise<T> {
    const from = `/api/event-projects/${sourceId}/documents/${sourceDocId}/images/`;
    const to = `/api/event-projects/${targetId}/documents/${targetDocId}/images/`;
    let json = JSON.stringify(content);
    const names = new Set(
      [...json.matchAll(new RegExp(`${from}([A-Za-z0-9][A-Za-z0-9._-]*)`, "g"))].map((m) => m[1]),
    );
    for (const name of names) {
      const stored = await this.files
        .copyFile(`event-projects/${targetId}/${targetDocId}`, {
          relativePath: `event-projects/${sourceId}/${sourceDocId}/${name}`,
          originalName: name,
          mimeType: "image",
        })
        .catch(() => null);
      if (stored) json = json.split(from + name).join(to + stored.filename);
    }
    return JSON.parse(json) as T;
  }
}

/**
 * `column` moved to the new edition: as many days after the new start as it
 * was after the old one, at the same wall-clock time in Paris. Shifting by the
 * raw interval instead would move a 20:00 block to 19:00 across a DST change.
 */
export function shiftedTimestamp(
  column: AnyPgColumn<{ data: Date }>,
  oldStart: Date,
  newStart: Date,
): SQL<Date> {
  const paris = (ts: SQL | AnyPgColumn) => sql`(${ts} AT TIME ZONE 'Europe/Paris')`;
  const oldDay = sql`${paris(sql`${oldStart.toISOString()}::timestamptz`)}::date`;
  const newDay = sql`${paris(sql`${newStart.toISOString()}::timestamptz`)}::date`;
  return sql<Date>`((${newDay} + (${paris(column)}::date - ${oldDay})) + ${paris(column)}::time) AT TIME ZONE 'Europe/Paris'`.mapWith(
    column,
  );
}
