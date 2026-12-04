import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { and, asc, desc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import type { ReadStream } from "node:fs";
import { DATABASE_CONNECTION, type Database } from "@common/database/database.module";
import type { AuthenticatedUser } from "@common/auth/types";
import { user as authUser } from "@common/auth/entities/user.schema";
import { AuditService, type AuditAction } from "@common/audit/audit.service";
import { FilesService } from "@common/files/files.service";
import {
  eventProjectDocuments,
  eventProjectDocumentVersions,
  type EventProjectDocument,
  type WrittenContent,
} from "../entities/event-project-document.schema";
import {
  CreateFromTemplateDto,
  CreateProjectDocumentDto,
  CreateWrittenDocumentDto,
  SaveWrittenContentDto,
  UpdateProjectDocumentDto,
} from "../dto/event-project-document.dto";
import { EventProjectsService } from "./event-projects.service";
import { DOCUMENT_ENTITY, fieldChanges } from "./project-activity";
import { assertContent, EMPTY_CONTENT } from "./written-content";
import { EventDocumentTemplatesService } from "./event-document-templates.service";
import { fillPlaceholders, frenchList, frenchLongDate } from "./fill-placeholders";

export interface ProjectDocumentVersionView {
  id: string;
  version: number;
  filename: string;
  mimeType: string;
  fileSize: number;
  note: string | null;
  uploadedAt: Date;
  uploadedByName: string | null;
}

export interface ProjectDocumentView extends Pick<
  EventProjectDocument,
  | "id"
  | "projectId"
  | "title"
  | "category"
  | "description"
  | "restricted"
  | "kind"
  | "revision"
  | "contentUpdatedAt"
  | "createdAt"
  | "updatedAt"
> {
  /** WRITTEN only: who saved the content last, for the list's "modifié par". */
  contentUpdatedByName: string | null;
  /** Null for a WRITTEN document: it has content, not files. */
  currentVersion: ProjectDocumentVersionView | null;
  versionCount: number;
}

export interface WrittenContentView {
  content: WrittenContent;
  revision: number;
  contentUpdatedAt: Date | null;
  contentUpdatedByName: string | null;
}

/** One feed line per person per stretch of editing, not one per autosave. */
const CONTENT_EDIT_WINDOW_MS = 15 * 60 * 1000;

const IMAGE_MIME_BY_EXTENSION: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
};

export interface StoredFileRef {
  filePath: string;
  filename: string;
  mimeType: string;
}

const VERSION_COLUMNS = {
  id: eventProjectDocumentVersions.id,
  documentId: eventProjectDocumentVersions.documentId,
  version: eventProjectDocumentVersions.version,
  filename: eventProjectDocumentVersions.filename,
  mimeType: eventProjectDocumentVersions.mimeType,
  fileSize: eventProjectDocumentVersions.fileSize,
  note: eventProjectDocumentVersions.note,
  uploadedAt: eventProjectDocumentVersions.uploadedAt,
  uploadedByName: authUser.name,
};

/**
 * Owns `event_project_documents` and their versions (GENERAL-165). Same access
 * as the project (the controller's groups), plus one narrower rule decided
 * here on every path: a `restricted` document exists only for the bureau and
 * the project's responsables. For anyone else it is a 404, never a 403, so a
 * guessed id does not even confirm the document exists.
 */
@Injectable()
export class EventProjectDocumentsService {
  constructor(
    @Inject(DATABASE_CONNECTION) private readonly db: Database,
    private readonly projects: EventProjectsService,
    private readonly files: FilesService,
    private readonly audit: AuditService,
    private readonly templates: EventDocumentTemplatesService,
  ) {}

  async list(
    projectId: string,
    user: AuthenticatedUser,
  ): Promise<{ canSeeRestricted: boolean; documents: ProjectDocumentView[] }> {
    await this.projects.requireProject(projectId);
    const canSeeRestricted = await this.projects.canSeeRestricted(user, projectId);
    const rows = await this.db
      .select()
      .from(eventProjectDocuments)
      .where(
        and(
          eq(eventProjectDocuments.projectId, projectId),
          isNull(eventProjectDocuments.deletedAt),
          canSeeRestricted ? undefined : eq(eventProjectDocuments.restricted, false),
        ),
      )
      .orderBy(asc(eventProjectDocuments.category), asc(eventProjectDocuments.title));
    return { canSeeRestricted, documents: await this.withVersions(rows) };
  }

  /** Categories already in use anywhere, for the upload form's suggestions. */
  async categories(): Promise<string[]> {
    const rows = await this.db
      .selectDistinct({ category: eventProjectDocuments.category })
      .from(eventProjectDocuments)
      .where(
        and(isNotNull(eventProjectDocuments.category), isNull(eventProjectDocuments.deletedAt)),
      )
      .orderBy(eventProjectDocuments.category);
    return rows.map((r) => r.category).filter((c): c is string => !!c);
  }

  async create(
    projectId: string,
    dto: CreateProjectDocumentDto,
    file: Express.Multer.File | undefined,
    user: AuthenticatedUser,
  ): Promise<ProjectDocumentView> {
    await this.projects.requireProject(projectId);
    if (!file) throw new BadRequestException("Aucun fichier reçu.");
    if (dto.restricted) await this.assertMayRestrict(user, projectId);
    const stored = await this.files.saveFile(
      `event-projects/${projectId}`,
      file,
      "project-document",
    );
    const id = await this.db.transaction(async (tx) => {
      const [row] = await tx
        .insert(eventProjectDocuments)
        .values({
          projectId,
          title: dto.title.trim(),
          category: clean(dto.category),
          description: clean(dto.description),
          restricted: dto.restricted ?? false,
          createdBy: user.sub,
        })
        .returning({ id: eventProjectDocuments.id });
      await tx.insert(eventProjectDocumentVersions).values({
        documentId: row.id,
        version: 1,
        filename: stored.originalName,
        mimeType: stored.mimeType,
        filePath: stored.relativePath,
        fileSize: stored.size,
        uploadedBy: user.sub,
      });
      return row.id;
    });
    await this.record(user, id, "CREATE", { title: dto.title.trim() });
    return this.findOne(projectId, id, user);
  }

  async update(
    projectId: string,
    documentId: string,
    dto: UpdateProjectDocumentDto,
    user: AuthenticatedUser,
  ): Promise<ProjectDocumentView> {
    const existing = await this.requireDocument(projectId, documentId, user);
    const patch: Partial<typeof eventProjectDocuments.$inferInsert> = { updatedAt: new Date() };
    if (dto.title !== undefined) patch.title = dto.title.trim();
    if (dto.category !== undefined) patch.category = clean(dto.category);
    if (dto.description !== undefined) patch.description = clean(dto.description);
    if (dto.restricted !== undefined && dto.restricted !== existing.restricted) {
      // Seeing it already proves the right for an unrestricted one: restricting
      // or lifting the flag is the bureau's and the responsables' call alone.
      await this.assertMayRestrict(user, projectId);
      patch.restricted = dto.restricted;
    }
    const changes: Record<string, unknown> = fieldChanges(existing, patch, [
      "title",
      "category",
      "restricted",
    ]);
    if (patch.description !== undefined && patch.description !== existing.description) {
      changes.description = { changed: true };
    }
    await this.db
      .update(eventProjectDocuments)
      .set(patch)
      .where(eq(eventProjectDocuments.id, documentId));
    if (Object.keys(changes).length > 0) await this.record(user, documentId, "UPDATE", changes);
    return this.findOne(projectId, documentId, user);
  }

  async remove(projectId: string, documentId: string, user: AuthenticatedUser): Promise<void> {
    const document = await this.requireDocument(projectId, documentId, user);
    await this.db
      .update(eventProjectDocuments)
      .set({ deletedAt: new Date(), updatedAt: new Date() })
      .where(eq(eventProjectDocuments.id, documentId));
    await this.record(user, documentId, "DELETE", { title: document.title });
  }

  async trash(
    projectId: string,
    user: AuthenticatedUser,
  ): Promise<{ id: string; title: string; deletedAt: Date | null }[]> {
    await this.projects.requireProject(projectId);
    const canSeeRestricted = await this.projects.canSeeRestricted(user, projectId);
    return this.db
      .select({
        id: eventProjectDocuments.id,
        title: eventProjectDocuments.title,
        deletedAt: eventProjectDocuments.deletedAt,
      })
      .from(eventProjectDocuments)
      .where(
        and(
          eq(eventProjectDocuments.projectId, projectId),
          isNotNull(eventProjectDocuments.deletedAt),
          canSeeRestricted ? undefined : eq(eventProjectDocuments.restricted, false),
        ),
      )
      .orderBy(desc(eventProjectDocuments.deletedAt))
      .limit(200);
  }

  async restore(
    projectId: string,
    documentId: string,
    user: AuthenticatedUser,
  ): Promise<ProjectDocumentView> {
    await this.requireDocument(projectId, documentId, user, { deleted: true });
    await this.db
      .update(eventProjectDocuments)
      .set({ deletedAt: null, updatedAt: new Date() })
      .where(eq(eventProjectDocuments.id, documentId));
    await this.record(user, documentId, "UPDATE", { restored: true });
    return this.findOne(projectId, documentId, user);
  }

  async versions(
    projectId: string,
    documentId: string,
    user: AuthenticatedUser,
  ): Promise<ProjectDocumentVersionView[]> {
    await this.requireDocument(projectId, documentId, user);
    const rows = await this.db
      .select(VERSION_COLUMNS)
      .from(eventProjectDocumentVersions)
      .leftJoin(authUser, eq(authUser.id, eventProjectDocumentVersions.uploadedBy))
      .where(eq(eventProjectDocumentVersions.documentId, documentId))
      .orderBy(desc(eventProjectDocumentVersions.version));
    return rows.map(({ documentId: _d, ...v }) => v);
  }

  async addVersion(
    projectId: string,
    documentId: string,
    file: Express.Multer.File | undefined,
    note: string | undefined,
    user: AuthenticatedUser,
  ): Promise<ProjectDocumentView> {
    const document = await this.requireDocument(projectId, documentId, user);
    assertKind(document, "FILE");
    if (!file) throw new BadRequestException("Aucun fichier reçu.");
    const stored = await this.files.saveFile(
      `event-projects/${projectId}`,
      file,
      "project-document",
    );
    const version = await this.db.transaction(async (tx) => {
      // The document row is the lock: two uploads at once would otherwise both
      // read the same max and the second would die on the unique index.
      await tx
        .select({ id: eventProjectDocuments.id })
        .from(eventProjectDocuments)
        .where(eq(eventProjectDocuments.id, documentId))
        .for("update");
      const [{ next }] = await tx
        .select({
          next: sql<number>`coalesce(max(${eventProjectDocumentVersions.version}), 0) + 1`,
        })
        .from(eventProjectDocumentVersions)
        .where(eq(eventProjectDocumentVersions.documentId, documentId));
      await tx.insert(eventProjectDocumentVersions).values({
        documentId,
        version: Number(next),
        filename: stored.originalName,
        mimeType: stored.mimeType,
        filePath: stored.relativePath,
        fileSize: stored.size,
        note: clean(note),
        uploadedBy: user.sub,
      });
      await tx
        .update(eventProjectDocuments)
        .set({ updatedAt: new Date() })
        .where(eq(eventProjectDocuments.id, documentId));
      return Number(next);
    });
    await this.record(user, documentId, "UPDATE", {
      version: { number: version, filename: stored.originalName },
    });
    return this.findOne(projectId, documentId, user);
  }

  /** The current version, or `versionId`, of a document the caller may see. */
  async fileFor(
    projectId: string,
    documentId: string,
    user: AuthenticatedUser,
    versionId?: string,
  ): Promise<StoredFileRef> {
    assertKind(await this.requireDocument(projectId, documentId, user), "FILE");
    const [row] = await this.db
      .select({
        filePath: eventProjectDocumentVersions.filePath,
        filename: eventProjectDocumentVersions.filename,
        mimeType: eventProjectDocumentVersions.mimeType,
      })
      .from(eventProjectDocumentVersions)
      .where(
        and(
          eq(eventProjectDocumentVersions.documentId, documentId),
          versionId ? eq(eventProjectDocumentVersions.id, versionId) : undefined,
        ),
      )
      .orderBy(desc(eventProjectDocumentVersions.version))
      .limit(1);
    if (!row) throw new NotFoundException("Fichier introuvable.");
    return row;
  }

  /** For linking a supporting document to a task: it must be this project's, and visible. */
  async assertVisible(
    projectId: string,
    documentId: string,
    user: AuthenticatedUser,
  ): Promise<void> {
    await this.requireDocument(projectId, documentId, user);
  }

  openFile(file: StoredFileRef): Promise<ReadStream> {
    return this.files.openStream(file.filePath);
  }

  // ── written documents (GENERAL-166) ─────────────────────────────────────────

  async createWritten(
    projectId: string,
    dto: CreateWrittenDocumentDto,
    user: AuthenticatedUser,
  ): Promise<ProjectDocumentView> {
    await this.projects.requireProject(projectId);
    if (dto.restricted) await this.assertMayRestrict(user, projectId);
    const content = dto.content ? assertContent(dto.content) : EMPTY_CONTENT;
    const [row] = await this.db
      .insert(eventProjectDocuments)
      .values({
        projectId,
        kind: "WRITTEN",
        title: dto.title.trim(),
        category: clean(dto.category),
        description: clean(dto.description),
        restricted: dto.restricted ?? false,
        content,
        revision: 1,
        contentUpdatedBy: user.sub,
        contentUpdatedAt: new Date(),
        createdBy: user.sub,
      })
      .returning({ id: eventProjectDocuments.id });
    await this.record(user, row.id, "CREATE", { title: dto.title.trim(), written: true });
    return this.findOne(projectId, row.id, user);
  }

  /**
   * A written document started from a template (GENERAL-167): a COPY of its
   * content with the project's title, date, place, responsables and type filled
   * in, so later edits to the template never reach it.
   */
  async createFromTemplate(
    projectId: string,
    dto: CreateFromTemplateDto,
    user: AuthenticatedUser,
  ): Promise<ProjectDocumentView> {
    if (dto.restricted) await this.assertMayRestrict(user, projectId);
    const [template, project] = await Promise.all([
      this.templates.require(dto.templateId),
      this.projects.findById(projectId),
    ]);
    const content = fillPlaceholders(template.content, {
      titre: project.title,
      date: project.startsAt ? frenchLongDate(project.startsAt) : "[date à définir]",
      lieu: project.location ?? "[lieu à définir]",
      responsables: frenchList(project.responsables.map((r) => `${r.firstName} ${r.lastName}`)),
      type: project.type?.name ?? "[type à définir]",
    });
    return this.createWritten(
      projectId,
      {
        title: dto.title ?? template.title,
        category: dto.category,
        restricted: dto.restricted,
        content,
      },
      user,
    );
  }

  async content(
    projectId: string,
    documentId: string,
    user: AuthenticatedUser,
  ): Promise<WrittenContentView> {
    const document = await this.requireDocument(projectId, documentId, user);
    assertKind(document, "WRITTEN");
    return {
      content: document.content ?? EMPTY_CONTENT,
      revision: document.revision,
      contentUpdatedAt: document.contentUpdatedAt,
      contentUpdatedByName: await this.userName(document.contentUpdatedBy),
    };
  }

  /**
   * Save the content, but only over the revision the editor loaded: two people
   * editing at once get a 409 naming who saved in between, never a silent
   * overwrite. There is no live co-editing (decided for GENERAL-166).
   */
  async saveContent(
    projectId: string,
    documentId: string,
    dto: SaveWrittenContentDto,
    user: AuthenticatedUser,
  ): Promise<{ revision: number; contentUpdatedAt: Date | null }> {
    const document = await this.requireDocument(projectId, documentId, user);
    assertKind(document, "WRITTEN");
    const content = assertContent(dto.content);
    const now = new Date();
    const [row] = await this.db
      .update(eventProjectDocuments)
      .set({
        content,
        revision: sql`${eventProjectDocuments.revision} + 1`,
        contentUpdatedBy: user.sub,
        contentUpdatedAt: now,
        updatedAt: now,
      })
      .where(
        and(
          eq(eventProjectDocuments.id, documentId),
          eq(eventProjectDocuments.revision, dto.baseRevision),
        ),
      )
      .returning({
        revision: eventProjectDocuments.revision,
        contentUpdatedAt: eventProjectDocuments.contentUpdatedAt,
      });
    if (!row) {
      const [current] = await this.db
        .select({
          by: eventProjectDocuments.contentUpdatedBy,
          revision: eventProjectDocuments.revision,
        })
        .from(eventProjectDocuments)
        .where(eq(eventProjectDocuments.id, documentId));
      const name = (await this.userName(current?.by ?? null)) ?? "quelqu'un";
      throw new ConflictException({
        code: "CONTENT_CONFLICT",
        revision: current?.revision ?? null,
        message: `${name} a modifié ce document depuis que tu l'as ouvert. Recharge-le pour voir sa version avant de continuer.`,
      });
    }
    const sameStretch =
      document.contentUpdatedBy === user.sub &&
      document.contentUpdatedAt !== null &&
      now.getTime() - document.contentUpdatedAt.getTime() < CONTENT_EDIT_WINDOW_MS;
    if (!sameStretch) await this.record(user, documentId, "UPDATE", { content: { changed: true } });
    return row;
  }

  /** An image pasted or inserted into a written document, stored beside it. */
  async uploadImage(
    projectId: string,
    documentId: string,
    file: Express.Multer.File | undefined,
    user: AuthenticatedUser,
  ): Promise<{ url: string }> {
    assertKind(await this.requireDocument(projectId, documentId, user), "WRITTEN");
    if (!file) throw new BadRequestException("Aucun fichier reçu.");
    const stored = await this.files.saveFile(
      `event-projects/${projectId}/${documentId}`,
      file,
      "image",
    );
    return {
      url: `/api/event-projects/${projectId}/documents/${documentId}/images/${stored.filename}`,
    };
  }

  /** An image of a written document, behind that document's own visibility. */
  async imageFile(
    projectId: string,
    documentId: string,
    filename: string,
    user: AuthenticatedUser,
  ): Promise<{ stream: ReadStream; mimeType: string }> {
    assertKind(await this.requireDocument(projectId, documentId, user), "WRITTEN");
    const mimeType =
      IMAGE_MIME_BY_EXTENSION[filename.slice(filename.lastIndexOf(".")).toLowerCase()];
    if (!mimeType) throw new NotFoundException("Image introuvable.");
    // openBucketStream refuses a filename that would leave this document's folder.
    const stream = await this.files.openBucketStream(
      `event-projects/${projectId}/${documentId}`,
      filename,
    );
    return { stream, mimeType };
  }

  // ── internals ─────────────────────────────────────────────────────────────

  private async findOne(
    projectId: string,
    documentId: string,
    user: AuthenticatedUser,
  ): Promise<ProjectDocumentView> {
    const [view] = await this.withVersions([
      await this.requireDocument(projectId, documentId, user),
    ]);
    return view;
  }

  private async requireDocument(
    projectId: string,
    documentId: string,
    user: AuthenticatedUser,
    opts: { deleted?: boolean } = {},
  ): Promise<EventProjectDocument> {
    const [row] = await this.db
      .select()
      .from(eventProjectDocuments)
      .where(
        and(
          eq(eventProjectDocuments.id, documentId),
          eq(eventProjectDocuments.projectId, projectId),
          opts.deleted
            ? isNotNull(eventProjectDocuments.deletedAt)
            : isNull(eventProjectDocuments.deletedAt),
        ),
      )
      .limit(1);
    const visible =
      row && (!row.restricted || (await this.projects.canSeeRestricted(user, projectId)));
    if (!row || !visible) throw new NotFoundException("Document introuvable.");
    return row;
  }

  private async assertMayRestrict(user: AuthenticatedUser, projectId: string): Promise<void> {
    if (!(await this.projects.canSeeRestricted(user, projectId))) {
      throw new ForbiddenException(
        "Seuls le bureau et les responsables du projet peuvent restreindre un document.",
      );
    }
  }

  private async userName(userId: string | null): Promise<string | null> {
    if (!userId) return null;
    const [row] = await this.db
      .select({ name: authUser.name })
      .from(authUser)
      .where(eq(authUser.id, userId))
      .limit(1);
    return row?.name ?? null;
  }

  private async withVersions(rows: EventProjectDocument[]): Promise<ProjectDocumentView[]> {
    if (rows.length === 0) return [];
    const versions = await this.db
      .select(VERSION_COLUMNS)
      .from(eventProjectDocumentVersions)
      .leftJoin(authUser, eq(authUser.id, eventProjectDocumentVersions.uploadedBy))
      .where(
        inArray(
          eventProjectDocumentVersions.documentId,
          rows.map((r) => r.id),
        ),
      )
      .orderBy(desc(eventProjectDocumentVersions.version));
    const editorIds = [
      ...new Set(rows.map((r) => r.contentUpdatedBy).filter((id): id is string => !!id)),
    ];
    const editors =
      editorIds.length === 0
        ? []
        : await this.db
            .select({ id: authUser.id, name: authUser.name })
            .from(authUser)
            .where(inArray(authUser.id, editorIds));
    const editorName = new Map(editors.map((e) => [e.id, e.name]));
    return rows.map((r) => {
      const own = versions
        .filter((v) => v.documentId === r.id)
        .map(({ documentId: _d, ...v }) => v);
      return {
        id: r.id,
        projectId: r.projectId,
        title: r.title,
        category: r.category,
        description: r.description,
        restricted: r.restricted,
        kind: r.kind,
        revision: r.revision,
        contentUpdatedAt: r.contentUpdatedAt,
        contentUpdatedByName: r.contentUpdatedBy
          ? (editorName.get(r.contentUpdatedBy) ?? null)
          : null,
        createdAt: r.createdAt,
        updatedAt: r.updatedAt,
        currentVersion: own[0] ?? null,
        versionCount: own.length,
      };
    });
  }

  private async record(
    user: AuthenticatedUser,
    documentId: string,
    action: AuditAction,
    changes: Record<string, unknown>,
  ): Promise<void> {
    await this.audit.record({
      userId: user.sub,
      entityType: DOCUMENT_ENTITY,
      entityId: documentId,
      action,
      changes,
    });
  }
}

function clean(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

function assertKind(document: EventProjectDocument, kind: EventProjectDocument["kind"]): void {
  if (document.kind !== kind) {
    throw new BadRequestException(
      kind === "FILE"
        ? "Un document rédigé n'a pas de fichier : ouvre-le dans l'éditeur."
        : "Ce document est un fichier, il ne s'ouvre pas dans l'éditeur.",
    );
  }
}
