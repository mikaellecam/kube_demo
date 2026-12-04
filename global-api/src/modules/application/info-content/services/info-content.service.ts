import { BadRequestException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { and, asc, eq, isNull } from "drizzle-orm";
import { DATABASE_CONNECTION, type Database } from "@common/database/database.module";
import { FilesService } from "@common/files/files.service";
import { infoContentItems, type InfoContentItem } from "../entities/info-content-item.schema";
import {
  type CreateInfoContentDto,
  type InfoCollection,
  type InfoContentItemDto,
  type UpdateInfoContentDto,
} from "../dto/info-content.dto";

const ALLOWED_IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"];

/**
 * Owns `info_content_items` — the BDE-authored info cards behind the mobile menu
 * sections (Mes avantages BDE, Guides de démarrage, Étudiants internationaux,
 * Les chants de l'INSA HdF). Immediate / unmoderated: BDE staff (the
 * `application` grant) create/edit directly; only published rows reach students.
 * Persistence only — auth is enforced by the controllers.
 */
@Injectable()
export class InfoContentService {
  constructor(
    @Inject(DATABASE_CONNECTION) private readonly db: Database,
    private readonly files: FilesService,
  ) {}

  private toDto(row: InfoContentItem): InfoContentItemDto {
    return {
      id: row.id,
      collection: row.collection,
      title: row.title,
      subtitle: row.subtitle,
      emoji: row.emoji,
      imageUrl: row.imageUrl,
      body: row.body,
      sortOrder: row.sortOrder,
      isPublished: row.isPublished,
    };
  }

  // ── admin (BDE authoring) ────────────────────────────────────────────────

  /** Every item in a collection (incl. unpublished), in display order. */
  async listAdmin(collection: InfoCollection): Promise<InfoContentItemDto[]> {
    const rows = await this.db
      .select()
      .from(infoContentItems)
      .where(and(eq(infoContentItems.collection, collection), isNull(infoContentItems.deletedAt)))
      .orderBy(asc(infoContentItems.sortOrder), asc(infoContentItems.createdAt));
    return rows.map((r) => this.toDto(r));
  }

  private async findRaw(id: string): Promise<InfoContentItem> {
    const [row] = await this.db
      .select()
      .from(infoContentItems)
      .where(and(eq(infoContentItems.id, id), isNull(infoContentItems.deletedAt)))
      .limit(1);
    if (!row) throw new NotFoundException("Contenu introuvable");
    return row;
  }

  async findAdminById(id: string): Promise<InfoContentItemDto> {
    return this.toDto(await this.findRaw(id));
  }

  /** Next free sort position in a collection (appends at the end). */
  private async nextSortOrder(collection: InfoCollection): Promise<number> {
    const rows = await this.db
      .select({ sortOrder: infoContentItems.sortOrder })
      .from(infoContentItems)
      .where(and(eq(infoContentItems.collection, collection), isNull(infoContentItems.deletedAt)))
      .orderBy(asc(infoContentItems.sortOrder));
    const max = rows.reduce((m, r) => Math.max(m, r.sortOrder), -1);
    return max + 1;
  }

  async create(dto: CreateInfoContentDto, userSub: string): Promise<InfoContentItemDto> {
    const [created] = await this.db
      .insert(infoContentItems)
      .values({
        collection: dto.collection,
        title: dto.title,
        subtitle: dto.subtitle ?? null,
        emoji: dto.emoji ?? null,
        imageUrl: dto.imageUrl ?? null,
        body: dto.body ?? "",
        isPublished: dto.isPublished ?? true,
        sortOrder: await this.nextSortOrder(dto.collection),
        createdBy: userSub,
      })
      .returning();
    return this.toDto(created);
  }

  async update(id: string, dto: UpdateInfoContentDto): Promise<InfoContentItemDto> {
    await this.findRaw(id);
    await this.db
      .update(infoContentItems)
      .set({
        ...(dto.title !== undefined && { title: dto.title }),
        ...(dto.subtitle !== undefined && { subtitle: dto.subtitle || null }),
        ...(dto.emoji !== undefined && { emoji: dto.emoji || null }),
        ...(dto.imageUrl !== undefined && { imageUrl: dto.imageUrl || null }),
        ...(dto.body !== undefined && { body: dto.body }),
        ...(dto.isPublished !== undefined && { isPublished: dto.isPublished }),
        ...(dto.sortOrder !== undefined && { sortOrder: dto.sortOrder }),
        updatedAt: new Date(),
      })
      .where(and(eq(infoContentItems.id, id), isNull(infoContentItems.deletedAt)));
    return this.findAdminById(id);
  }

  async remove(id: string): Promise<void> {
    await this.findRaw(id);
    await this.db
      .update(infoContentItems)
      .set({ deletedAt: new Date(), updatedAt: new Date() })
      .where(eq(infoContentItems.id, id));
  }

  /** Persist a new card order for a collection (only its own items are touched). */
  async reorder(collection: InfoCollection, orderedIds: string[]): Promise<InfoContentItemDto[]> {
    const rows = await this.db
      .select({ id: infoContentItems.id })
      .from(infoContentItems)
      .where(and(eq(infoContentItems.collection, collection), isNull(infoContentItems.deletedAt)));
    const known = new Set(rows.map((r) => r.id));
    if (orderedIds.length !== known.size || orderedIds.some((id) => !known.has(id))) {
      throw new BadRequestException(
        "La liste doit contenir exactement les éléments actifs de la section.",
      );
    }
    const now = new Date();
    await this.db.transaction(async (tx) => {
      for (let i = 0; i < orderedIds.length; i++) {
        await tx
          .update(infoContentItems)
          .set({ sortOrder: i, updatedAt: now })
          .where(eq(infoContentItems.id, orderedIds[i]));
      }
    });
    return this.listAdmin(collection);
  }

  /** Validate + store a cover image. Returns its relative public URL. */
  async uploadImage(file: Express.Multer.File): Promise<{ url: string }> {
    if (!file) throw new BadRequestException("Aucun fichier reçu.");
    if (!ALLOWED_IMAGE_TYPES.includes(file.mimetype)) {
      throw new BadRequestException("Format non supporté (PNG, JPEG, WEBP ou GIF).");
    }
    const stored = await this.files.saveFile("info-content", file, "image");
    return { url: `/api/application/info-content-images/${stored.filename}` };
  }

  // ── public (students) ────────────────────────────────────────────────────

  /** Published cards in a collection, in display order. */
  async listPublished(collection: InfoCollection): Promise<InfoContentItemDto[]> {
    const rows = await this.db
      .select()
      .from(infoContentItems)
      .where(
        and(
          eq(infoContentItems.collection, collection),
          eq(infoContentItems.isPublished, true),
          isNull(infoContentItems.deletedAt),
        ),
      )
      .orderBy(asc(infoContentItems.sortOrder), asc(infoContentItems.createdAt));
    return rows.map((r) => this.toDto(r));
  }

  /** One published card (detail / deep link). 404 if missing or unpublished. */
  async findPublishedById(collection: InfoCollection, id: string): Promise<InfoContentItemDto> {
    const [row] = await this.db
      .select()
      .from(infoContentItems)
      .where(
        and(
          eq(infoContentItems.id, id),
          eq(infoContentItems.collection, collection),
          eq(infoContentItems.isPublished, true),
          isNull(infoContentItems.deletedAt),
        ),
      )
      .limit(1);
    if (!row) throw new NotFoundException("Contenu introuvable");
    return this.toDto(row);
  }
}
