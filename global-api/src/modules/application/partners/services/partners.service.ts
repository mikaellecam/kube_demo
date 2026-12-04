import { BadRequestException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { and, asc, eq, inArray, isNull, notInArray } from "drizzle-orm";
import { DATABASE_CONNECTION, type Database } from "@common/database/database.module";
import { FilesService } from "@common/files/files.service";
import { AuthGroup, type AuthenticatedUser } from "@common/auth/types";
import { StudentsService } from "@modules/students/services/students.service";
import { CotisantsService } from "@modules/cotisants/services/cotisants.service";
import { partners, type Partner } from "../entities/partner.schema";
import { partnerCategories } from "../entities/partner-category.schema";
import { partnerCategoryLinks } from "../entities/partner-category-link.schema";
import {
  type CreatePartnerDto,
  type PartnerAddress,
  type PartnerAdminDto,
  type PartnerCategoryRefDto,
  type PartnerOfferDto,
  type PartnerPublicDto,
  type UpdatePartnerDto,
} from "../dto/partner.dto";
import { isOfferLive, normalizePartnerOffers, parisToday } from "./partner-offers";

const ALLOWED_IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"];

/** Keep in sync with @ArrayMaxSize on SetPartnerCategoriesDto's consumers. */
export const MAX_PARTNER_CATEGORIES = 3;

const toAddress = (row: Partner): PartnerAddress | null =>
  row.addressLabel !== null && row.lat !== null && row.lng !== null
    ? { label: row.addressLabel, lat: row.lat, lng: row.lng }
    : null;

/** The three columns together, so a label never outlives its point. */
const addressColumns = (address: PartnerAddress | null) => ({
  addressLabel: address?.label ?? null,
  lat: address?.lat ?? null,
  lng: address?.lng ?? null,
});

/**
 * Owns `partners`, `partner_categories` links and the jsonb `offers` array — the
 * BDE's brand partnerships behind the mobile "Partenaires" screen. Immediate /
 * unmoderated: staff holding the `partenaires` grant create and edit directly;
 * only published rows reach students.
 *
 * Persistence only — auth is enforced by the controllers, with ONE exception
 * that has to live here: `codesUnlockedFor`. Whether a caller may see a promo
 * code depends on their cotisation, which no decorator can express, and the
 * withholding has to happen in the same pass that builds the DTO or the code
 * leaks into the response body.
 */
@Injectable()
export class PartnersService {
  constructor(
    @Inject(DATABASE_CONNECTION) private readonly db: Database,
    private readonly files: FilesService,
    private readonly students: StudentsService,
    private readonly cotisants: CotisantsService,
  ) {}

  // ── category fan-out ───────────────────────────────────────────────────────

  /** One query for a whole list: partnerId → its active categories, in order. */
  private async getCategoriesForPartners(
    partnerIds: string[],
  ): Promise<Map<string, PartnerCategoryRefDto[]>> {
    const map = new Map<string, PartnerCategoryRefDto[]>();
    if (partnerIds.length === 0) return map;
    const rows = await this.db
      .select({
        partnerId: partnerCategoryLinks.partnerId,
        id: partnerCategories.id,
        slug: partnerCategories.slug,
        name: partnerCategories.name,
      })
      .from(partnerCategoryLinks)
      .innerJoin(partnerCategories, eq(partnerCategoryLinks.categoryId, partnerCategories.id))
      .where(
        and(
          inArray(partnerCategoryLinks.partnerId, partnerIds),
          isNull(partnerCategoryLinks.deletedAt),
          isNull(partnerCategories.deletedAt),
        ),
      )
      .orderBy(asc(partnerCategories.sortOrder), asc(partnerCategories.name));
    for (const row of rows) {
      const list = map.get(row.partnerId) ?? [];
      list.push({ id: row.id, slug: row.slug, name: row.name });
      map.set(row.partnerId, list);
    }
    return map;
  }

  // ── mappers ────────────────────────────────────────────────────────────────

  private toAdminDto(row: Partner, categories: PartnerCategoryRefDto[]): PartnerAdminDto {
    return {
      id: row.id,
      name: row.name,
      logoUrl: row.logoUrl,
      description: row.description,
      websiteUrl: row.websiteUrl,
      address: toAddress(row),
      cotisantsOnly: row.cotisantsOnly,
      categories,
      offers: row.offers,
      sortOrder: row.sortOrder,
      isPublished: row.isPublished,
    };
  }

  /**
   * The student-facing shape. Two filters in one pass: drop offers outside their
   * date window, and blank every `code` when the caller has not earned it.
   */
  private toPublicDto(
    row: Partner,
    categories: PartnerCategoryRefDto[],
    codesUnlocked: boolean,
    today: string,
  ): PartnerPublicDto {
    const codeLocked = row.cotisantsOnly && !codesUnlocked;
    const offers: PartnerOfferDto[] = row.offers
      .filter((offer) => isOfferLive(offer, today))
      .map((offer) => (codeLocked ? { ...offer, code: null } : offer));
    return {
      id: row.id,
      name: row.name,
      logoUrl: row.logoUrl,
      description: row.description,
      websiteUrl: row.websiteUrl,
      address: toAddress(row),
      categories,
      codeLocked,
      offers,
    };
  }

  /**
   * May this caller see promo codes?
   *
   * Staff author these codes in the dashboard, so hiding them in the app would be
   * theatre — anyone who is not a student is unlocked. For a student it is the
   * same cotisation `/api/me` reports, so the app and this gate never disagree.
   */
  private async codesUnlockedFor(user: AuthenticatedUser): Promise<boolean> {
    if (user.group !== AuthGroup.STUDENTS) return true;
    const studentId = await this.students.findIdByAuthUser(user.sub);
    if (!studentId) return false;
    const { isCotisant } = await this.cotisants.cardStatus(studentId);
    return isCotisant;
  }

  // ── admin (BDE authoring) ──────────────────────────────────────────────────

  /** Every live partner (incl. drafts), in display order. */
  async listAdmin(): Promise<PartnerAdminDto[]> {
    const rows = await this.db
      .select()
      .from(partners)
      .where(isNull(partners.deletedAt))
      .orderBy(asc(partners.sortOrder), asc(partners.createdAt));
    const categories = await this.getCategoriesForPartners(rows.map((r) => r.id));
    return rows.map((r) => this.toAdminDto(r, categories.get(r.id) ?? []));
  }

  private async findRaw(id: string): Promise<Partner> {
    const [row] = await this.db
      .select()
      .from(partners)
      .where(and(eq(partners.id, id), isNull(partners.deletedAt)))
      .limit(1);
    if (!row) throw new NotFoundException("Partenaire introuvable");
    return row;
  }

  async findAdminById(id: string): Promise<PartnerAdminDto> {
    const row = await this.findRaw(id);
    const categories = await this.getCategoriesForPartners([id]);
    return this.toAdminDto(row, categories.get(id) ?? []);
  }

  /** Next free sort position (appends at the end). */
  private async nextSortOrder(): Promise<number> {
    const rows = await this.db
      .select({ sortOrder: partners.sortOrder })
      .from(partners)
      .where(isNull(partners.deletedAt));
    return rows.reduce((m, r) => Math.max(m, r.sortOrder), -1) + 1;
  }

  async create(dto: CreatePartnerDto, userSub: string): Promise<PartnerAdminDto> {
    let created: Partner;
    try {
      [created] = await this.db
        .insert(partners)
        .values({
          name: dto.name,
          logoUrl: dto.logoUrl ?? null,
          description: dto.description ?? "",
          websiteUrl: dto.websiteUrl ?? null,
          ...addressColumns(dto.address ?? null),
          cotisantsOnly: dto.cotisantsOnly ?? false,
          offers: normalizePartnerOffers(dto.offers ?? []),
          isPublished: dto.isPublished ?? true,
          sortOrder: await this.nextSortOrder(),
          createdBy: userSub,
        })
        .returning();
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw new BadRequestException(`Un partenaire « ${dto.name} » existe déjà.`);
      }
      throw err;
    }
    if (dto.categoryIds?.length) await this.setCategories(created.id, dto.categoryIds);
    return this.findAdminById(created.id);
  }

  async update(id: string, dto: UpdatePartnerDto): Promise<PartnerAdminDto> {
    await this.findRaw(id);
    try {
      await this.db
        .update(partners)
        .set({
          ...(dto.name !== undefined && { name: dto.name }),
          ...(dto.logoUrl !== undefined && { logoUrl: dto.logoUrl || null }),
          ...(dto.description !== undefined && { description: dto.description }),
          ...(dto.websiteUrl !== undefined && { websiteUrl: dto.websiteUrl || null }),
          ...(dto.address !== undefined && addressColumns(dto.address)),
          ...(dto.cotisantsOnly !== undefined && { cotisantsOnly: dto.cotisantsOnly }),
          ...(dto.offers !== undefined && { offers: normalizePartnerOffers(dto.offers) }),
          ...(dto.isPublished !== undefined && { isPublished: dto.isPublished }),
          ...(dto.sortOrder !== undefined && { sortOrder: dto.sortOrder }),
          updatedAt: new Date(),
        })
        .where(and(eq(partners.id, id), isNull(partners.deletedAt)));
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw new BadRequestException(`Un partenaire « ${dto.name ?? ""} » existe déjà.`);
      }
      throw err;
    }
    return this.findAdminById(id);
  }

  async remove(id: string): Promise<void> {
    await this.findRaw(id);
    await this.db
      .update(partners)
      .set({ deletedAt: new Date(), updatedAt: new Date() })
      .where(eq(partners.id, id));
  }

  /** Persist a new partner order. The list must be exactly the live partners. */
  async reorder(orderedIds: string[]): Promise<PartnerAdminDto[]> {
    const rows = await this.db
      .select({ id: partners.id })
      .from(partners)
      .where(isNull(partners.deletedAt));
    const known = new Set(rows.map((r) => r.id));
    if (orderedIds.length !== known.size || orderedIds.some((id) => !known.has(id))) {
      throw new BadRequestException("La liste doit contenir exactement les partenaires actifs.");
    }
    const now = new Date();
    await this.db.transaction(async (tx) => {
      for (let i = 0; i < orderedIds.length; i++) {
        await tx
          .update(partners)
          .set({ sortOrder: i, updatedAt: now })
          .where(eq(partners.id, orderedIds[i]));
      }
    });
    return this.listAdmin();
  }

  /** Replace a partner's full category set (soft-delete dropped, upsert/restore kept). */
  async setCategories(partnerId: string, categoryIds: string[]): Promise<PartnerCategoryRefDto[]> {
    const unique = [...new Set(categoryIds)];
    if (unique.length > MAX_PARTNER_CATEGORIES) {
      throw new BadRequestException(
        `Un partenaire peut avoir au maximum ${MAX_PARTNER_CATEGORIES} catégories.`,
      );
    }
    await this.findRaw(partnerId);
    if (unique.length > 0) {
      const found = await this.db
        .select({ id: partnerCategories.id })
        .from(partnerCategories)
        .where(and(inArray(partnerCategories.id, unique), isNull(partnerCategories.deletedAt)));
      if (found.length !== unique.length) {
        throw new BadRequestException("Une ou plusieurs catégories sont inconnues ou archivées.");
      }
    }
    const now = new Date();
    await this.db.transaction(async (tx) => {
      await tx
        .update(partnerCategoryLinks)
        .set({ deletedAt: now, updatedAt: now })
        .where(
          and(
            eq(partnerCategoryLinks.partnerId, partnerId),
            isNull(partnerCategoryLinks.deletedAt),
            unique.length ? notInArray(partnerCategoryLinks.categoryId, unique) : undefined,
          ),
        );
      if (unique.length) {
        await tx
          .insert(partnerCategoryLinks)
          .values(unique.map((categoryId) => ({ partnerId, categoryId })))
          .onConflictDoUpdate({
            target: [partnerCategoryLinks.partnerId, partnerCategoryLinks.categoryId],
            set: { deletedAt: null, updatedAt: now },
          });
      }
    });
    return (await this.getCategoriesForPartners([partnerId])).get(partnerId) ?? [];
  }

  /** Validate + store a partner logo. Returns its relative public URL. */
  async uploadImage(file: Express.Multer.File): Promise<{ url: string }> {
    if (!file) throw new BadRequestException("Aucun fichier reçu.");
    if (!ALLOWED_IMAGE_TYPES.includes(file.mimetype)) {
      throw new BadRequestException("Format non supporté (PNG, JPEG, WEBP ou GIF).");
    }
    const stored = await this.files.saveFile("partners", file, "image");
    return { url: `/api/application/partner-images/${stored.filename}` };
  }

  // ── public (students) ──────────────────────────────────────────────────────

  /** Published partners in display order, gated and date-filtered for this caller. */
  async listPublic(user: AuthenticatedUser): Promise<PartnerPublicDto[]> {
    const rows = await this.db
      .select()
      .from(partners)
      .where(and(eq(partners.isPublished, true), isNull(partners.deletedAt)))
      .orderBy(asc(partners.sortOrder), asc(partners.createdAt));
    if (rows.length === 0) return [];
    // Both resolved once for the whole list rather than per row.
    const [categories, codesUnlocked] = await Promise.all([
      this.getCategoriesForPartners(rows.map((r) => r.id)),
      this.codesUnlockedFor(user),
    ]);
    const today = parisToday();
    return rows.map((r) => this.toPublicDto(r, categories.get(r.id) ?? [], codesUnlocked, today));
  }
}

function isUniqueViolation(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code: string }).code === "23505"
  );
}
