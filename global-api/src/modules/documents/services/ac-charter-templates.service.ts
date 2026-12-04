import { BadRequestException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { and, asc, desc, eq, isNotNull, isNull, sql } from "drizzle-orm";
import type { ReadStream } from "node:fs";
import { DATABASE_CONNECTION, type Database } from "@common/database/database.module";
import { FilesService } from "@common/files/files.service";
import { DOCX_MIME_TYPE } from "@common/files/file-type";
import { toIsoDate } from "@common/auth/charter-access";
import { AppSettingsService } from "@modules/settings/services/app-settings.service";
import { organizations } from "@modules/organizations/entities/organization.schema";
import { acCharterTemplates } from "../entities/ac-charter-template.schema";
import { acCharters } from "../entities/ac-charter.schema";
import type {
  CharterOrgType,
  CharterTemplateDto,
  PublishCharterTemplateDto,
} from "../dto/ac-charter.dto";

type TemplateRow = typeof acCharterTemplates.$inferSelect;
type TemplateFile = { filePath: string; filename: string; mimeType: string };
export type TemplateFormat = "pdf" | "docx";

const CHARTER_TEMPLATE_BUCKET = "ac-documents/charter-templates";

/**
 * What "in force" means, in one place. Written once because `currentRow`,
 * `currentRowsByType` and the supersede sweep inside `publish` must agree
 * exactly: a predicate that drifts between the reader and the sweep leaves two
 * published rows of one type and trips the partial unique.
 */
const LIVE_TEMPLATE = [
  isNull(acCharterTemplates.deletedAt),
  isNotNull(acCharterTemplates.publishedAt),
  isNull(acCharterTemplates.supersededAt),
] as const;

/**
 * The blank charters the BDE publishes for its organizations to sign. TWO
 * SERIES, one for clubs and one for associations.
 *
 * Every operation here is scoped to `orgType`, and that scoping is the whole
 * point of the split: the version counter, the "in force" lookup and the
 * supersede sweep inside `publish` all filter on it. Global versions of any of
 * the three make the two series interfere, which is exactly the bug this
 * replaces (a club charter uploaded second was numbered v2, and publishing it
 * retired the association charter).
 *
 * Upload creates a DRAFT, which is inert. Publishing is a separate, deliberate
 * act because it is the single most consequential button in the feature: with a
 * re-sign date it re-clocks every organization OF THAT TYPE at once.
 */
@Injectable()
export class AcCharterTemplatesService {
  constructor(
    @Inject(DATABASE_CONNECTION) private readonly db: Database,
    private readonly files: FilesService,
    private readonly settings: AppSettingsService,
  ) {}

  /** Every version of both series, newest first within each. */
  async list(orgType?: CharterOrgType): Promise<CharterTemplateDto[]> {
    const rows = await this.db
      .select()
      .from(acCharterTemplates)
      .where(
        and(
          isNull(acCharterTemplates.deletedAt),
          orgType ? eq(acCharterTemplates.orgType, orgType) : undefined,
        ),
      )
      .orderBy(asc(acCharterTemplates.orgType), desc(acCharterTemplates.version));
    return rows.map((row) => this.toDto(row));
  }

  /**
   * The template in force for one type, or null while the BDE has published none
   * for it. A club and an association never see the same row.
   */
  async current(orgType: CharterOrgType): Promise<CharterTemplateDto | null> {
    const row = await this.currentRow(orgType);
    return row ? this.toDto(row) : null;
  }

  async currentRow(orgType: CharterOrgType): Promise<TemplateRow | null> {
    const [row] = await this.db
      .select()
      .from(acCharterTemplates)
      .where(and(eq(acCharterTemplates.orgType, orgType), ...LIVE_TEMPLATE))
      .limit(1);
    return row ?? null;
  }

  /**
   * Both templates in force, keyed by type, in ONE query.
   *
   * The compliance board and the BDE review queue each need to resolve a
   * template per row across a mixed list of clubs and associations. Calling
   * `currentRow` per row would be a query per organization on the page whose job
   * is to list them all; the partial unique on `org_type` caps this at two rows.
   */
  async currentRowsByType(): Promise<Map<CharterOrgType, TemplateRow>> {
    const rows = await this.db
      .select()
      .from(acCharterTemplates)
      .where(and(...LIVE_TEMPLATE));
    return new Map(rows.map((row) => [row.orgType as CharterOrgType, row]));
  }

  /** The type of one organization, which decides which charter it signs. */
  async orgTypeFor(orgId: string): Promise<CharterOrgType | null> {
    const [row] = await this.db
      .select({ type: organizations.type })
      .from(organizations)
      .where(and(eq(organizations.id, orgId), isNull(organizations.deletedAt)))
      .limit(1);
    return row && row.type !== "UMBRELLA" ? row.type : null;
  }

  async create(
    input: { orgType: CharterOrgType; label: string; notes?: string },
    file: Express.Multer.File,
    docx: Express.Multer.File | undefined,
    userId: string,
  ): Promise<CharterTemplateDto> {
    const stored = await this.files.saveFile(CHARTER_TEMPLATE_BUCKET, file, "document");
    const storedDocx = docx
      ? await this.files.saveFile(CHARTER_TEMPLATE_BUCKET, docx, "docx")
      : null;
    // Scoped to the type, so the first club charter is v1 rather than v2 of the
    // associations'. That is the whole symptom this column exists to fix.
    const [{ next }] = await this.db
      .select({ next: sql<number>`coalesce(max(${acCharterTemplates.version}), 0) + 1` })
      .from(acCharterTemplates)
      .where(eq(acCharterTemplates.orgType, input.orgType));

    const [created] = await this.db
      .insert(acCharterTemplates)
      .values({
        orgType: input.orgType,
        version: Number(next),
        label: input.label,
        filePath: stored.relativePath,
        filename: stored.originalName,
        mimeType: stored.mimeType,
        fileSize: stored.size,
        docxPath: storedDocx?.relativePath ?? null,
        docxFilename: storedDocx?.originalName ?? null,
        docxSize: storedDocx?.size ?? null,
        notes: input.notes ?? null,
        publishedBy: userId,
      })
      .returning();
    return this.toDto(created);
  }

  /**
   * Attach or replace the Word copy of a version, published or not.
   *
   * Allowed on the version in force because the Word file is a convenience copy
   * of the PDF, not what organizations sign against: adding it must not cost a
   * new version, whose publication would flag every existing signature outdated.
   * The replaced file stays on disk, like everything in this bucket.
   */
  async attachDocx(id: string, file: Express.Multer.File): Promise<CharterTemplateDto> {
    await this.rowFor(id);
    const stored = await this.files.saveFile(CHARTER_TEMPLATE_BUCKET, file, "docx");
    const [updated] = await this.db
      .update(acCharterTemplates)
      .set({
        docxPath: stored.relativePath,
        docxFilename: stored.originalName,
        docxSize: stored.size,
        updatedAt: new Date(),
      })
      .where(eq(acCharterTemplates.id, id))
      .returning();
    return this.toDto(updated);
  }

  /**
   * Put a draft into force, superseding whatever was there FOR ITS TYPE.
   *
   * The supersede sweep is scoped to `row.orgType`, never global. Unscoped, it
   * is the bug this feature was reported as: publishing the club charter
   * retires the association one, every association's template join finds
   * nothing, and every association silently drops to NOT_APPLICABLE.
   *
   * `resignBy` is invalidation trigger 1. It is validated to be at least the
   * configured grace window away: a date in the past, or a few days out, would
   * move every organization of that type straight past its block date the same
   * afternoon, with no warning and no reminder ever sent. With no grace
   * configured nothing blocks at all, so the floor is simply tomorrow.
   */
  async publish(
    id: string,
    dto: PublishCharterTemplateDto,
    userId: string,
  ): Promise<CharterTemplateDto> {
    const [row] = await this.db
      .select()
      .from(acCharterTemplates)
      .where(and(eq(acCharterTemplates.id, id), isNull(acCharterTemplates.deletedAt)))
      .limit(1);
    if (!row) throw new NotFoundException(`Charte type ${id} introuvable`);
    if (row.publishedAt) {
      throw new BadRequestException("Cette version de la charte est déjà publiée.");
    }

    if (dto.resignBy) {
      const grace = (await this.settings.charterLimits()).graceDays;
      const earliest = this.earliestResignBy(grace ?? 0);
      if (dto.resignBy < earliest) {
        throw new BadRequestException(
          grace
            ? `La date limite de re-signature doit laisser au moins ${grace} jours, soit le ${earliest} au plus tôt.`
            : `La date limite de re-signature doit être dans le futur, soit le ${earliest} au plus tôt.`,
        );
      }
    }

    const now = new Date();
    return this.db.transaction(async (tx) => {
      // Supersede first: the partial unique index allows exactly one published,
      // non-superseded template PER TYPE, so publishing before superseding would
      // violate it rather than replace it. Scoped to this draft's own type, so
      // the other series is untouched.
      await tx
        .update(acCharterTemplates)
        .set({ supersededAt: now, updatedAt: now })
        .where(and(eq(acCharterTemplates.orgType, row.orgType), ...LIVE_TEMPLATE));
      const [published] = await tx
        .update(acCharterTemplates)
        .set({
          publishedAt: now,
          resignBy: dto.resignBy ?? null,
          publishedBy: userId,
          updatedAt: now,
        })
        .where(eq(acCharterTemplates.id, id))
        .returning();
      return this.toDto(published);
    });
  }

  /**
   * Drop a version the BDE should not have uploaded. Soft delete, so the file
   * stays in the ten-year bucket and the version number is never reused.
   *
   * Two refusals, both about consequences a delete button cannot show. Deleting
   * the version IN FORCE would leave its type with none: `computeCharterStatus`
   * returns NOT_APPLICABLE with no template, so every club or association of that
   * type would silently drop out of the campaign and out of the write block.
   * Replacing it is what `publish` is for. Deleting a version organizations have
   * SIGNED would take away the BDE's own copy of the document they signed, which
   * is the reason the file is kept for ten years in the first place.
   */
  async remove(id: string): Promise<void> {
    const [row] = await this.db
      .select()
      .from(acCharterTemplates)
      .where(and(eq(acCharterTemplates.id, id), isNull(acCharterTemplates.deletedAt)))
      .limit(1);
    if (!row) throw new NotFoundException(`Charte type ${id} introuvable`);
    if (row.publishedAt && !row.supersededAt) {
      throw new BadRequestException(
        "Cette version est en vigueur. Publiez la version qui la remplace, puis supprimez celle-ci.",
      );
    }

    const [signed] = await this.db
      .select({ id: acCharters.id })
      .from(acCharters)
      .where(and(eq(acCharters.templateId, id), isNull(acCharters.deletedAt)))
      .limit(1);
    if (signed) {
      throw new BadRequestException(
        "Des organisations ont signé cette version, elle ne peut plus être supprimée.",
      );
    }

    const now = new Date();
    await this.db
      .update(acCharterTemplates)
      .set({ deletedAt: now, updatedAt: now })
      .where(eq(acCharterTemplates.id, id));
  }

  async fileFor(id: string, format: TemplateFormat = "pdf"): Promise<TemplateFile> {
    return this.pick(await this.rowFor(id), format);
  }

  /**
   * The blank charter one organization downloads, resolved from its own type.
   * 404s until the BDE has published one for that type.
   */
  async currentFileForOrg(orgId: string, format: TemplateFormat = "pdf"): Promise<TemplateFile> {
    const orgType = await this.orgTypeFor(orgId);
    const row = orgType ? await this.currentRow(orgType) : null;
    if (!row) {
      throw new NotFoundException("Aucune charte type n'est publiée pour le moment.");
    }
    return this.pick(row, format);
  }

  private async rowFor(id: string): Promise<TemplateRow> {
    const [row] = await this.db
      .select()
      .from(acCharterTemplates)
      .where(and(eq(acCharterTemplates.id, id), isNull(acCharterTemplates.deletedAt)))
      .limit(1);
    if (!row) throw new NotFoundException(`Charte type ${id} introuvable`);
    return row;
  }

  private pick(row: TemplateRow, format: TemplateFormat): TemplateFile {
    if (format === "pdf") {
      return { filePath: row.filePath, filename: row.filename, mimeType: row.mimeType };
    }
    if (!row.docxPath || !row.docxFilename) {
      throw new NotFoundException("Cette charte n'est pas disponible en .docx.");
    }
    return { filePath: row.docxPath, filename: row.docxFilename, mimeType: DOCX_MIME_TYPE };
  }

  async openFile(file: { filePath: string }): Promise<ReadStream> {
    return this.files.openStream(file.filePath);
  }

  private earliestResignBy(graceDays: number): string {
    const today = toIsoDate(new Date());
    const [y, m, d] = today.split("-").map(Number);
    // At least tomorrow even with no tolerance configured: a re-sign date of
    // today is a deadline nobody can meet.
    const shifted = new Date(Date.UTC(y, m - 1, d) + Math.max(graceDays, 1) * 86_400_000);
    return shifted.toISOString().slice(0, 10);
  }

  private toDto(row: TemplateRow): CharterTemplateDto {
    return {
      id: row.id,
      orgType: row.orgType as CharterOrgType,
      version: row.version,
      label: row.label,
      filename: row.filename,
      mimeType: row.mimeType,
      fileSize: row.fileSize,
      docxFilename: row.docxFilename,
      docxSize: row.docxSize,
      publishedAt: row.publishedAt,
      resignBy: row.resignBy,
      supersededAt: row.supersededAt,
      publishedBy: row.publishedBy,
      notes: row.notes,
      isCurrent: !!row.publishedAt && !row.supersededAt && !row.deletedAt,
    };
  }
}
