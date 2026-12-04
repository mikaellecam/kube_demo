import { BadRequestException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import type { ReadStream } from "node:fs";
import { DATABASE_CONNECTION, type Database } from "@common/database/database.module";
import { FilesService } from "@common/files/files.service";
import { toIsoDate } from "@common/auth/charter-access";
import { user } from "@common/auth/entities/user.schema";
import { acMandates } from "@modules/organizations/entities/ac-mandate.schema";
import { acDocuments } from "../entities/ac-document.schema";
import { acDocumentVersions } from "../entities/ac-document-version.schema";
import { acDocumentAssemblies } from "../entities/ac-document-assembly.schema";
import { acDocumentCategories } from "../entities/ac-document-category.schema";
import { AcAssembliesService } from "./ac-assemblies.service";
import type {
  AcDocumentDto,
  AcDocumentQueryDto,
  AcDocumentVersionDto,
  CopyAcDocumentDto,
  CopyMandateDocumentsDto,
  CreateAcDocumentDto,
  DocumentScope,
  UpdateAcDocumentDto,
} from "../dto/ac-document.dto";

type DocumentRow = typeof acDocuments.$inferSelect;
type VersionRow = typeof acDocumentVersions.$inferSelect;
/** A version plus the uploader's name, resolved from `user` at read time. */
type VersionWithAuthor = VersionRow & { uploadedByName: string | null };

/** What a download route needs, resolved and already scoped. */
export interface DocumentDownload {
  filePath: string;
  filename: string;
  mimeType: string;
}

/**
 * The A&C filing cabinet.
 *
 * Optional and unpoliced by design: nothing here is validated by the BDE, no
 * category is mandatory, and an association that never opens it loses nothing.
 * The single exception is the charter, whose signed PDF is filed here like any
 * other document and marked `systemLocked` so the org cannot unfile the record
 * its own compliance hangs off.
 */
@Injectable()
export class AcDocumentsService {
  constructor(
    @Inject(DATABASE_CONNECTION) private readonly db: Database,
    private readonly files: FilesService,
    private readonly assemblies: AcAssembliesService,
  ) {}

  async list(orgId: string, query: AcDocumentQueryDto = {}): Promise<AcDocumentDto[]> {
    const filters = [eq(acDocuments.orgId, orgId), isNull(acDocuments.deletedAt)];
    if (query.categoryId) filters.push(eq(acDocuments.categoryId, query.categoryId));
    if (query.mandateId) filters.push(eq(acDocuments.mandateId, query.mandateId));

    const rows = await this.db
      .select({
        document: acDocuments,
        categoryName: acDocumentCategories.name,
        categorySlug: acDocumentCategories.slug,
        mandateYear: acMandates.mandateYear,
        passationDate: acMandates.passationDate,
      })
      .from(acDocuments)
      .leftJoin(acDocumentCategories, eq(acDocumentCategories.id, acDocuments.categoryId))
      // The archived-mandate predicate lives in ON, never in WHERE: in WHERE a
      // soft-deleted mandate would make its documents vanish entirely instead of
      // simply losing their year label.
      .leftJoin(
        acMandates,
        and(eq(acMandates.id, acDocuments.mandateId), isNull(acMandates.deletedAt)),
      )
      .where(and(...filters))
      .orderBy(desc(acDocuments.createdAt));

    if (rows.length === 0) return [];

    const ids = rows.map((r) => r.document.id);
    const [versions, links] = await Promise.all([
      this.db
        .select({ version: acDocumentVersions, uploadedByName: user.name })
        .from(acDocumentVersions)
        // LEFT: `uploaded_by` is a free-text sub, and a charter filed by an
        // account since deleted must still list its file.
        .leftJoin(user, eq(user.id, acDocumentVersions.uploadedBy))
        .where(inArray(acDocumentVersions.documentId, ids))
        .then((rows) => rows.map((r) => ({ ...r.version, uploadedByName: r.uploadedByName }))),
      this.db
        .select()
        .from(acDocumentAssemblies)
        .where(inArray(acDocumentAssemblies.documentId, ids)),
    ]);

    const today = toIsoDate(new Date());
    const dtos = rows.map((r) =>
      this.toDto(
        r.document,
        { name: r.categoryName, slug: r.categorySlug },
        { year: r.mandateYear, passationDate: r.passationDate },
        versions.filter((v) => v.documentId === r.document.id),
        links.filter((l) => l.documentId === r.document.id).map((l) => l.assemblyId),
        today,
      ),
    );

    const filtered = query.assemblyId
      ? dtos.filter((d) => d.assemblyIds.includes(query.assemblyId!))
      : dtos;
    return query.includeArchived ? filtered : filtered.filter((d) => !d.isArchived);
  }

  async findOne(id: string, orgScope: string | undefined): Promise<AcDocumentDto> {
    const row = await this.require(id, orgScope);
    const all = await this.list(row.orgId, { includeArchived: true });
    const found = all.find((d) => d.id === id);
    if (!found) throw new NotFoundException(`Document ${id} introuvable`);
    return found;
  }

  async create(
    orgId: string,
    dto: CreateAcDocumentDto,
    file: Express.Multer.File | undefined,
    uploadedBy: string,
  ): Promise<AcDocumentDto> {
    const mandateId = await this.resolveScope(orgId, dto.scope, dto.mandateId);
    if (dto.assemblyId) await this.assemblies.require(dto.assemblyId, orgId);

    const [created] = await this.db
      .insert(acDocuments)
      .values({
        orgId,
        categoryId: dto.categoryId,
        customCategory: dto.customCategory ?? null,
        title: dto.title,
        description: dto.description ?? null,
        scope: dto.scope,
        mandateId,
      })
      .returning();

    if (file) await this.storeVersion(created, file, undefined, uploadedBy);
    if (dto.assemblyId) {
      await this.db
        .insert(acDocumentAssemblies)
        .values({ documentId: created.id, assemblyId: dto.assemblyId });
    }
    return this.findOne(created.id, orgId);
  }

  /**
   * Add a version rather than overwriting one. A statuts amended at an AGE keeps
   * the text that was in force before it, which is the whole point of filing.
   */
  async addVersion(
    id: string,
    orgScope: string | undefined,
    file: Express.Multer.File,
    note: string | undefined,
    uploadedBy: string,
  ): Promise<AcDocumentDto> {
    const row = await this.require(id, orgScope);
    // The charter's filed PDF is replaced by submitting a new charter for
    // review, never by quietly versioning the accepted one underneath the BDE.
    this.assertNotSystemLocked(row, "remplacé");
    await this.storeVersion(row, file, note, uploadedBy);
    return this.findOne(id, orgScope);
  }

  async update(
    id: string,
    dto: UpdateAcDocumentDto,
    orgScope: string | undefined,
  ): Promise<AcDocumentDto> {
    const row = await this.require(id, orgScope);
    this.assertNotSystemLocked(row, "modifié");

    const patch: Partial<typeof acDocuments.$inferInsert> = { updatedAt: new Date() };
    if (dto.title !== undefined) patch.title = dto.title;
    if (dto.description !== undefined) patch.description = dto.description ?? null;
    if (dto.categoryId !== undefined) patch.categoryId = dto.categoryId;
    if (dto.customCategory !== undefined) patch.customCategory = dto.customCategory ?? null;

    if (dto.scope !== undefined || dto.mandateId !== undefined) {
      const scope = dto.scope ?? row.scope;
      const requested =
        dto.mandateId !== undefined ? (dto.mandateId ?? undefined) : (row.mandateId ?? undefined);
      patch.scope = scope;
      patch.mandateId = await this.resolveScope(row.orgId, scope, requested);
    }

    await this.db.update(acDocuments).set(patch).where(eq(acDocuments.id, id));
    return this.findOne(id, orgScope);
  }

  async archive(id: string, orgScope: string | undefined): Promise<{ id: string }> {
    const row = await this.require(id, orgScope);
    this.assertNotSystemLocked(row, "supprimé");
    await this.db
      .update(acDocuments)
      .set({ deletedAt: new Date(), updatedAt: new Date() })
      .where(eq(acDocuments.id, id));
    // Soft only. The bytes stay: the upload tree is append-only, and a document
    // retired by mistake has to be recoverable.
    return { id };
  }

  async restore(id: string, orgScope: string | undefined): Promise<AcDocumentDto> {
    const [row] = await this.db.select().from(acDocuments).where(eq(acDocuments.id, id)).limit(1);
    if (!row) throw new NotFoundException(`Document ${id} introuvable`);
    if (orgScope && row.orgId !== orgScope)
      throw new NotFoundException(`Document ${id} introuvable`);
    await this.db
      .update(acDocuments)
      .set({ deletedAt: null, updatedAt: new Date() })
      .where(eq(acDocuments.id, id));
    return this.findOne(id, orgScope);
  }

  /**
   * Carry one document into another term. The bytes are copied, so replacing the
   * file on the new copy never rewrites last year's.
   */
  async copy(
    id: string,
    dto: CopyAcDocumentDto,
    orgScope: string | undefined,
    uploadedBy: string,
  ): Promise<AcDocumentDto> {
    const source = await this.require(id, orgScope);
    const scope: DocumentScope = dto.mandateId ? "MANDATE" : "PERMANENT";
    const mandateId = await this.resolveScope(source.orgId, scope, dto.mandateId);

    const [created] = await this.db
      .insert(acDocuments)
      .values({
        orgId: source.orgId,
        categoryId: source.categoryId,
        customCategory: source.customCategory,
        title: dto.title ?? source.title,
        description: source.description,
        scope,
        mandateId,
        copiedFromId: source.id,
      })
      .returning();

    const current = await this.currentVersionRow(source.id);
    if (current) {
      const stored = await this.files.copyFile(`ac-documents/${source.orgId}`, {
        relativePath: current.filePath,
        originalName: current.filename,
        mimeType: current.mimeType,
      });
      await this.db.insert(acDocumentVersions).values({
        documentId: created.id,
        version: 1,
        filename: stored.originalName,
        mimeType: stored.mimeType,
        filePath: stored.relativePath,
        fileSize: stored.size,
        note: `Copie de « ${source.title} »`,
        uploadedBy,
      });
    }
    return this.findOne(created.id, orgScope);
  }

  /**
   * Roll a whole term's filing forward at passation.
   *
   * Defaults to structure only: titles and categories with no files, so the
   * incoming bureau opens the cabinet and sees a to-do list rather than last
   * year's documents wearing this year's label. `includeFiles` is for the
   * genuinely unchanged ones (statuts, règlement intérieur).
   */
  async copyMandate(
    orgId: string,
    dto: CopyMandateDocumentsDto,
    uploadedBy: string,
  ): Promise<{ created: number }> {
    if (dto.fromMandateId === dto.toMandateId) {
      throw new BadRequestException("Les deux mandats doivent être différents.");
    }
    await this.requireMandate(orgId, dto.toMandateId);

    const sources = await this.db
      .select()
      .from(acDocuments)
      .where(
        and(
          eq(acDocuments.orgId, orgId),
          eq(acDocuments.mandateId, dto.fromMandateId),
          isNull(acDocuments.deletedAt),
        ),
      );

    let created = 0;
    for (const source of sources) {
      // The charter is a per-year signature, not a template to carry forward.
      if (source.systemLocked) continue;
      const [copy] = await this.db
        .insert(acDocuments)
        .values({
          orgId,
          categoryId: source.categoryId,
          customCategory: source.customCategory,
          title: source.title,
          description: source.description,
          scope: "MANDATE",
          mandateId: dto.toMandateId,
          copiedFromId: source.id,
        })
        .returning();
      created += 1;

      if (!dto.includeFiles) continue;
      const current = await this.currentVersionRow(source.id);
      if (!current) continue;
      const stored = await this.files.copyFile(`ac-documents/${orgId}`, {
        relativePath: current.filePath,
        originalName: current.filename,
        mimeType: current.mimeType,
      });
      await this.db.insert(acDocumentVersions).values({
        documentId: copy.id,
        version: 1,
        filename: stored.originalName,
        mimeType: stored.mimeType,
        filePath: stored.relativePath,
        fileSize: stored.size,
        note: "Report de mandat",
        uploadedBy,
      });
    }
    return { created };
  }

  async attachAssembly(
    id: string,
    assemblyId: string,
    orgScope: string | undefined,
  ): Promise<AcDocumentDto> {
    const row = await this.require(id, orgScope);
    await this.assemblies.require(assemblyId, row.orgId);
    await this.db
      .insert(acDocumentAssemblies)
      .values({ documentId: id, assemblyId })
      .onConflictDoNothing();
    return this.findOne(id, orgScope);
  }

  async detachAssembly(
    id: string,
    assemblyId: string,
    orgScope: string | undefined,
  ): Promise<AcDocumentDto> {
    await this.require(id, orgScope);
    await this.db
      .delete(acDocumentAssemblies)
      .where(
        and(
          eq(acDocumentAssemblies.documentId, id),
          eq(acDocumentAssemblies.assemblyId, assemblyId),
        ),
      );
    return this.findOne(id, orgScope);
  }

  /**
   * Resolve a document's current file for download, optionally hard-scoped.
   *
   * The version is matched against its parent document rather than looked up
   * directly, so a guessed id from another association 404s instead of resolving.
   * Same shape as `TreasuryRequestsService.attachmentForDownload`.
   */
  async documentForDownload(
    id: string,
    restrictToOrgId?: string,
    versionId?: string,
  ): Promise<DocumentDownload> {
    const row = await this.require(id, restrictToOrgId);
    const versions = await this.db
      .select()
      .from(acDocumentVersions)
      .where(eq(acDocumentVersions.documentId, row.id));
    const version = versionId
      ? versions.find((v) => v.id === versionId)
      : this.pickCurrent(versions);
    if (!version) throw new NotFoundException("Fichier introuvable");
    return { filePath: version.filePath, filename: version.filename, mimeType: version.mimeType };
  }

  async openFile(file: DocumentDownload): Promise<ReadStream> {
    return this.files.openStream(file.filePath);
  }

  /**
   * File a signed charter into the cabinet. Called only by the charter service,
   * which owns the workflow; the document row is what makes the charter visible
   * in the org's own filing rather than in a parallel place.
   */
  async createCharterDocument(input: {
    orgId: string;
    categoryId: string;
    title: string;
    mandateId: string | null;
    file: Express.Multer.File;
    uploadedBy: string;
  }): Promise<{ documentId: string }> {
    const [created] = await this.db
      .insert(acDocuments)
      .values({
        orgId: input.orgId,
        categoryId: input.categoryId,
        title: input.title,
        // PERMANENT: a signed charter is evidence of what was signed on a day,
        // and must not disappear from the cabinet when that term ends.
        scope: "PERMANENT",
        mandateId: null,
        systemLocked: true,
      })
      .returning();
    await this.storeVersion(created, input.file, "Charte signée", input.uploadedBy);
    return { documentId: created.id };
  }

  async require(id: string, orgScope: string | undefined): Promise<DocumentRow> {
    const [row] = await this.db
      .select()
      .from(acDocuments)
      .where(and(eq(acDocuments.id, id), isNull(acDocuments.deletedAt)))
      .limit(1);
    if (!row) throw new NotFoundException(`Document ${id} introuvable`);
    if (orgScope && row.orgId !== orgScope) {
      throw new NotFoundException(`Document ${id} introuvable`);
    }
    return row;
  }

  private assertNotSystemLocked(row: DocumentRow, verb: string): void {
    if (row.systemLocked) {
      throw new BadRequestException(
        `Ce document est géré par la plateforme et ne peut pas être ${verb}.`,
      );
    }
  }

  private async storeVersion(
    document: DocumentRow,
    file: Express.Multer.File,
    note: string | undefined,
    uploadedBy: string,
  ): Promise<void> {
    const stored = await this.files.saveFile(`ac-documents/${document.orgId}`, file, "document");
    const [{ next }] = await this.db
      .select({ next: sql<number>`coalesce(max(${acDocumentVersions.version}), 0) + 1` })
      .from(acDocumentVersions)
      .where(eq(acDocumentVersions.documentId, document.id));
    await this.db.insert(acDocumentVersions).values({
      documentId: document.id,
      version: Number(next),
      filename: stored.originalName,
      mimeType: stored.mimeType,
      filePath: stored.relativePath,
      fileSize: stored.size,
      note: note ?? null,
      uploadedBy,
    });
  }

  private async currentVersionRow(documentId: string): Promise<VersionRow | null> {
    const rows = await this.db
      .select()
      .from(acDocumentVersions)
      .where(eq(acDocumentVersions.documentId, documentId));
    return this.pickCurrent(rows);
  }

  private pickCurrent<T extends { version: number }>(rows: T[]): T | null {
    if (rows.length === 0) return null;
    return rows.reduce((a, b) => (b.version > a.version ? b : a));
  }

  /** Keep `scope` and `mandateId` consistent before the database has to say so. */
  private async resolveScope(
    orgId: string,
    scope: DocumentScope,
    mandateId: string | undefined,
  ): Promise<string | null> {
    if (scope === "PERMANENT") return null;
    if (!mandateId) {
      throw new BadRequestException("Un document de mandat doit être rattaché à un mandat.");
    }
    await this.requireMandate(orgId, mandateId);
    return mandateId;
  }

  private async requireMandate(orgId: string, mandateId: string): Promise<void> {
    const [row] = await this.db
      .select({ id: acMandates.id })
      .from(acMandates)
      .where(
        and(
          eq(acMandates.id, mandateId),
          eq(acMandates.orgId, orgId),
          isNull(acMandates.deletedAt),
        ),
      )
      .limit(1);
    if (!row) throw new NotFoundException(`Mandat ${mandateId} introuvable`);
  }

  private toDto(
    row: DocumentRow,
    category: { name: string | null; slug: string | null },
    mandate: { year: string | null; passationDate: string | null },
    versions: VersionWithAuthor[],
    assemblyIds: string[],
    today: string,
  ): AcDocumentDto {
    const current = this.pickCurrent(versions);
    // Derived, never stored: a term's filing archives itself the day the handover
    // happens, and no job has to move it.
    const isArchived =
      row.scope === "MANDATE" && !!mandate.passationDate && mandate.passationDate < today;
    return {
      id: row.id,
      orgId: row.orgId,
      title: row.title,
      description: row.description,
      categoryId: row.categoryId,
      categoryName: category.name,
      categorySlug: category.slug,
      customCategory: row.customCategory,
      scope: row.scope,
      mandateId: row.mandateId,
      mandateYear: mandate.year,
      assemblyIds,
      systemLocked: row.systemLocked,
      copiedFromId: row.copiedFromId,
      isArchived,
      currentVersion: current ? this.toVersionDto(current) : null,
      versionCount: versions.length,
      createdAt: row.createdAt,
      archivedAt: row.deletedAt,
    };
  }

  private toVersionDto(row: VersionWithAuthor): AcDocumentVersionDto {
    return {
      id: row.id,
      version: row.version,
      filename: row.filename,
      mimeType: row.mimeType,
      fileSize: row.fileSize,
      note: row.note,
      uploadedBy: row.uploadedBy,
      uploadedByName: row.uploadedByName,
      uploadedAt: row.uploadedAt,
    };
  }
}
