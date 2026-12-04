import { Inject, Injectable } from "@nestjs/common";
import { and, asc, eq, isNull, ne } from "drizzle-orm";
import { DATABASE_CONNECTION, type Database } from "@common/database/database.module";
import { legalDocuments, type LegalDocument } from "../entities/legal-document.schema";
import {
  LEGAL_DOCUMENT_DEFAULT_TITLES,
  LegalDocumentSlug,
  type LegalDocumentDto,
  type LegalDocumentSummaryDto,
  type UpdateLegalDocumentDto,
} from "../dto/legal-document.dto";

/**
 * Owns the `legal_documents` table — one row per slug, created on first save.
 * Persistence only; auth lives on the controllers (public read, BDI write).
 */
@Injectable()
export class LegalDocumentsService {
  constructor(@Inject(DATABASE_CONNECTION) private readonly db: Database) {}

  private toDto(slug: LegalDocumentSlug, row: LegalDocument | undefined): LegalDocumentDto {
    return {
      slug,
      title: row?.title?.trim() || LEGAL_DOCUMENT_DEFAULT_TITLES[slug],
      body: row?.body ?? "",
      // Only meaningful once something has actually been written: an untouched
      // row would otherwise advertise a "last updated" date for an empty page.
      updatedAt: row && row.body.trim() ? row.updatedAt.toISOString() : null,
    };
  }

  /**
   * Every document that exists, i.e. has a non-empty body. Drives the mobile
   * settings rows, so an unwritten CGU adds no row rather than an empty page.
   */
  async list(): Promise<LegalDocumentSummaryDto[]> {
    const rows = await this.db
      .select()
      .from(legalDocuments)
      .where(and(isNull(legalDocuments.deletedAt), ne(legalDocuments.body, "")))
      .orderBy(asc(legalDocuments.slug));
    return rows.map((row) => {
      const slug = row.slug as LegalDocumentSlug;
      return {
        slug,
        title: row.title.trim() || LEGAL_DOCUMENT_DEFAULT_TITLES[slug],
        updatedAt: row.updatedAt.toISOString(),
      };
    });
  }

  /** One document. Returns empty defaults rather than 404 when never authored. */
  async get(slug: LegalDocumentSlug): Promise<LegalDocumentDto> {
    const [row] = await this.db
      .select()
      .from(legalDocuments)
      .where(and(eq(legalDocuments.slug, slug), isNull(legalDocuments.deletedAt)))
      .limit(1);
    return this.toDto(slug, row);
  }

  /** Upsert the document. Every save republishes: `updatedAt` is the shown date. */
  async update(
    slug: LegalDocumentSlug,
    dto: UpdateLegalDocumentDto,
    userSub: string,
  ): Promise<LegalDocumentDto> {
    const values = {
      ...(dto.title !== undefined && { title: dto.title }),
      ...(dto.body !== undefined && { body: dto.body }),
      updatedBy: userSub,
      updatedAt: new Date(),
    };

    // Deliberately NOT filtered on `deletedAt`: `slug` is unique, so a
    // soft-deleted row would make the insert below fail forever. Saving over one
    // revives it instead.
    const [existing] = await this.db
      .select({ id: legalDocuments.id })
      .from(legalDocuments)
      .where(eq(legalDocuments.slug, slug))
      .limit(1);

    if (existing) {
      const [updated] = await this.db
        .update(legalDocuments)
        .set({ ...values, deletedAt: null })
        .where(eq(legalDocuments.id, existing.id))
        .returning();
      return this.toDto(slug, updated);
    }
    const [created] = await this.db
      .insert(legalDocuments)
      .values({ slug, ...values })
      .returning();
    return this.toDto(slug, created);
  }
}
