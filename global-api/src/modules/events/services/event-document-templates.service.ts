import { ConflictException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { DATABASE_CONNECTION, type Database } from "@common/database/database.module";
import type { AuthenticatedUser } from "@common/auth/types";
import { user as authUser } from "@common/auth/entities/user.schema";
import {
  eventDocumentTemplates,
  type EventDocumentTemplate,
} from "../entities/event-document-template.schema";
import {
  CreateDocumentTemplateDto,
  SaveWrittenContentDto,
  UpdateDocumentTemplateDto,
} from "../dto/event-project-document.dto";
import { assertContent, EMPTY_CONTENT } from "./written-content";

export interface DocumentTemplateSummary extends Pick<
  EventDocumentTemplate,
  "id" | "title" | "description" | "updatedAt" | "contentUpdatedAt"
> {
  contentUpdatedByName: string | null;
}

export interface DocumentTemplateView extends DocumentTemplateSummary {
  content: EventDocumentTemplate["content"];
  revision: number;
}

const SUMMARY_COLUMNS = {
  id: eventDocumentTemplates.id,
  title: eventDocumentTemplates.title,
  description: eventDocumentTemplates.description,
  updatedAt: eventDocumentTemplates.updatedAt,
  contentUpdatedAt: eventDocumentTemplates.contentUpdatedAt,
  contentUpdatedByName: authUser.name,
};

/**
 * Owns `event_document_templates` (GENERAL-167). Every BDE member edits them,
 * like the rest of the project space; the controller's groups are the gate. A
 * content save follows the written-document rule: only over the revision the
 * editor loaded, otherwise a 409 naming who saved in between.
 */
@Injectable()
export class EventDocumentTemplatesService {
  constructor(@Inject(DATABASE_CONNECTION) private readonly db: Database) {}

  list(): Promise<DocumentTemplateSummary[]> {
    return this.db
      .select(SUMMARY_COLUMNS)
      .from(eventDocumentTemplates)
      .leftJoin(authUser, eq(authUser.id, eventDocumentTemplates.contentUpdatedBy))
      .where(isNull(eventDocumentTemplates.deletedAt))
      .orderBy(asc(eventDocumentTemplates.title));
  }

  async findOne(id: string): Promise<DocumentTemplateView> {
    const row = await this.require(id);
    return {
      id: row.id,
      title: row.title,
      description: row.description,
      updatedAt: row.updatedAt,
      contentUpdatedAt: row.contentUpdatedAt,
      content: row.content,
      revision: row.revision,
      contentUpdatedByName: await this.userName(row.contentUpdatedBy),
    };
  }

  async create(
    dto: CreateDocumentTemplateDto,
    user: AuthenticatedUser,
  ): Promise<DocumentTemplateView> {
    const [row] = await this.db
      .insert(eventDocumentTemplates)
      .values({
        title: dto.title.trim(),
        description: dto.description?.trim() || null,
        content: dto.content ? assertContent(dto.content) : EMPTY_CONTENT,
        contentUpdatedBy: user.sub,
        contentUpdatedAt: new Date(),
        createdBy: user.sub,
      })
      .returning({ id: eventDocumentTemplates.id });
    return this.findOne(row.id);
  }

  async update(id: string, dto: UpdateDocumentTemplateDto): Promise<DocumentTemplateView> {
    await this.require(id);
    const patch: Partial<typeof eventDocumentTemplates.$inferInsert> = { updatedAt: new Date() };
    if (dto.title !== undefined) patch.title = dto.title.trim();
    if (dto.description !== undefined) patch.description = dto.description?.trim() || null;
    await this.db
      .update(eventDocumentTemplates)
      .set(patch)
      .where(eq(eventDocumentTemplates.id, id));
    return this.findOne(id);
  }

  async saveContent(
    id: string,
    dto: SaveWrittenContentDto,
    user: AuthenticatedUser,
  ): Promise<{ revision: number; contentUpdatedAt: Date | null }> {
    await this.require(id);
    const content = assertContent(dto.content);
    const now = new Date();
    const [row] = await this.db
      .update(eventDocumentTemplates)
      .set({
        content,
        revision: sql`${eventDocumentTemplates.revision} + 1`,
        contentUpdatedBy: user.sub,
        contentUpdatedAt: now,
        updatedAt: now,
      })
      .where(
        and(
          eq(eventDocumentTemplates.id, id),
          eq(eventDocumentTemplates.revision, dto.baseRevision),
        ),
      )
      .returning({
        revision: eventDocumentTemplates.revision,
        contentUpdatedAt: eventDocumentTemplates.contentUpdatedAt,
      });
    if (!row) {
      const current = await this.require(id);
      const name = (await this.userName(current.contentUpdatedBy)) ?? "quelqu'un";
      throw new ConflictException({
        code: "CONTENT_CONFLICT",
        revision: current.revision,
        message: `${name} a modifié ce modèle depuis que tu l'as ouvert. Recharge-le pour voir sa version avant de continuer.`,
      });
    }
    return row;
  }

  /** Soft: documents already made from it are copies and stay as they are. */
  async remove(id: string): Promise<void> {
    await this.require(id);
    await this.db
      .update(eventDocumentTemplates)
      .set({ deletedAt: new Date(), updatedAt: new Date() })
      .where(eq(eventDocumentTemplates.id, id));
  }

  /** For `EventProjectDocumentsService.createFromTemplate`. */
  async require(id: string): Promise<EventDocumentTemplate> {
    const [row] = await this.db
      .select()
      .from(eventDocumentTemplates)
      .where(and(eq(eventDocumentTemplates.id, id), isNull(eventDocumentTemplates.deletedAt)))
      .limit(1);
    if (!row) throw new NotFoundException("Modèle introuvable.");
    return row;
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
}
