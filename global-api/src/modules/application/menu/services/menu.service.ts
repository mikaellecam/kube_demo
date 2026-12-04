import { BadRequestException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { and, asc, eq, isNull } from "drizzle-orm";
import { DATABASE_CONNECTION, type Database } from "@common/database/database.module";
import { appMenuItems, type AppMenuItem } from "../entities/app-menu-item.schema";
import {
  APP_MENU_VARIANTS,
  type AppMenuItemDto,
  type AppMenuScreen,
  type CreateAppMenuItemDto,
  type UpdateAppMenuItemDto,
} from "../dto/app-menu.dto";

/**
 * The two structural singletons at the top of the services hub: the campus map
 * banner (whose image is bundled in the app) and the search bar (whose target is
 * fixed). They are seeded by migration and can be hidden or renamed, but never
 * created or deleted — otherwise deleting one would be unrecoverable from the
 * dashboard, since creating one is refused.
 */
const SINGLETON_VARIANTS = ["BANNER", "SEARCH"];

/**
 * Owns `app_menu_items` — the entry points of the mobile app (services hub tiles
 * and Profil rows). Immediate / unmoderated: BDE staff holding the `application`
 * grant edit directly, and only visible rows reach students.
 * Persistence only, auth is enforced by the controllers.
 */
@Injectable()
export class MenuService {
  constructor(@Inject(DATABASE_CONNECTION) private readonly db: Database) {}

  private toDto(row: AppMenuItem): AppMenuItemDto {
    return {
      id: row.id,
      screen: row.screen as AppMenuScreen,
      key: row.key,
      label: row.label,
      icon: row.icon,
      variant: row.variant,
      href: row.href,
      isVisible: row.isVisible,
      sortOrder: row.sortOrder,
    };
  }

  /** A variant belongs to exactly one screen, and the pairing is not a DB constraint. */
  private assertVariant(screen: AppMenuScreen, variant: string): void {
    if (!APP_MENU_VARIANTS[screen].includes(variant)) {
      throw new BadRequestException(
        `Type invalide pour cet écran (${APP_MENU_VARIANTS[screen].join(" | ")}).`,
      );
    }
  }

  // ── admin (BDE authoring) ────────────────────────────────────────────────

  /** Every entry on a screen (incl. hidden), in display order. */
  async listAdmin(screen: AppMenuScreen): Promise<AppMenuItemDto[]> {
    const rows = await this.db
      .select()
      .from(appMenuItems)
      .where(and(eq(appMenuItems.screen, screen), isNull(appMenuItems.deletedAt)))
      .orderBy(asc(appMenuItems.sortOrder), asc(appMenuItems.createdAt));
    return rows.map((r) => this.toDto(r));
  }

  private async findRaw(id: string): Promise<AppMenuItem> {
    const [row] = await this.db
      .select()
      .from(appMenuItems)
      .where(and(eq(appMenuItems.id, id), isNull(appMenuItems.deletedAt)))
      .limit(1);
    if (!row) throw new NotFoundException("Entrée de menu introuvable");
    return row;
  }

  async findAdminById(id: string): Promise<AppMenuItemDto> {
    return this.toDto(await this.findRaw(id));
  }

  /** Next free sort position on a screen (appends at the end). */
  private async nextSortOrder(screen: AppMenuScreen): Promise<number> {
    const rows = await this.db
      .select({ sortOrder: appMenuItems.sortOrder })
      .from(appMenuItems)
      .where(and(eq(appMenuItems.screen, screen), isNull(appMenuItems.deletedAt)));
    return rows.reduce((m, r) => Math.max(m, r.sortOrder), -1) + 1;
  }

  async create(dto: CreateAppMenuItemDto, userSub: string): Promise<AppMenuItemDto> {
    this.assertVariant(dto.screen, dto.variant);
    if (SINGLETON_VARIANTS.includes(dto.variant)) {
      throw new BadRequestException(
        "La bannière et la barre de recherche existent déjà, elles peuvent seulement être masquées ou renommées.",
      );
    }
    if (!dto.href) {
      throw new BadRequestException("Une destination est obligatoire.");
    }
    const [existing] = await this.db
      .select({ id: appMenuItems.id })
      .from(appMenuItems)
      .where(and(eq(appMenuItems.key, dto.key), isNull(appMenuItems.deletedAt)))
      .limit(1);
    if (existing) {
      throw new BadRequestException("Cet identifiant est déjà utilisé.");
    }
    const [created] = await this.db
      .insert(appMenuItems)
      .values({
        screen: dto.screen,
        key: dto.key,
        label: dto.label,
        icon: dto.icon ?? null,
        variant: dto.variant,
        href: dto.href,
        isVisible: dto.isVisible ?? true,
        sortOrder: await this.nextSortOrder(dto.screen),
        createdBy: userSub,
        updatedBy: userSub,
      })
      .returning();
    return this.toDto(created);
  }

  async update(id: string, dto: UpdateAppMenuItemDto, userSub: string): Promise<AppMenuItemDto> {
    const row = await this.findRaw(id);
    if (dto.variant !== undefined) {
      this.assertVariant(row.screen as AppMenuScreen, dto.variant);
    }
    await this.db
      .update(appMenuItems)
      .set({
        ...(dto.label !== undefined && { label: dto.label }),
        ...(dto.icon !== undefined && { icon: dto.icon || null }),
        ...(dto.variant !== undefined && { variant: dto.variant }),
        ...(dto.href !== undefined && { href: dto.href || null }),
        ...(dto.isVisible !== undefined && { isVisible: dto.isVisible }),
        ...(dto.sortOrder !== undefined && { sortOrder: dto.sortOrder }),
        updatedBy: userSub,
        updatedAt: new Date(),
      })
      .where(and(eq(appMenuItems.id, id), isNull(appMenuItems.deletedAt)));
    return this.findAdminById(id);
  }

  async remove(id: string): Promise<void> {
    const row = await this.findRaw(id);
    if (SINGLETON_VARIANTS.includes(row.variant)) {
      throw new BadRequestException(
        "La bannière et la barre de recherche ne peuvent pas être supprimées, masque-les plutôt.",
      );
    }
    await this.db
      .update(appMenuItems)
      .set({ deletedAt: new Date(), updatedAt: new Date() })
      .where(eq(appMenuItems.id, id));
  }

  /** Persist a new order for one screen (only its own entries are touched). */
  async reorder(screen: AppMenuScreen, orderedIds: string[]): Promise<AppMenuItemDto[]> {
    const rows = await this.db
      .select({ id: appMenuItems.id })
      .from(appMenuItems)
      .where(and(eq(appMenuItems.screen, screen), isNull(appMenuItems.deletedAt)));
    const known = new Set(rows.map((r) => r.id));
    if (orderedIds.length !== known.size || orderedIds.some((id) => !known.has(id))) {
      throw new BadRequestException("La liste doit contenir exactement les entrées de l'écran.");
    }
    const now = new Date();
    await this.db.transaction(async (tx) => {
      for (let i = 0; i < orderedIds.length; i++) {
        await tx
          .update(appMenuItems)
          .set({ sortOrder: i, updatedAt: now })
          .where(eq(appMenuItems.id, orderedIds[i]));
      }
    });
    return this.listAdmin(screen);
  }

  // ── public (students) ────────────────────────────────────────────────────

  /**
   * Every visible entry, both screens, in one call — the mobile app caches it
   * under a single key and splits it client-side. Hidden rows are absent from
   * the payload entirely rather than flagged, so a tile pulled because its page
   * is not ready does not leak its label to students.
   */
  async listPublic(): Promise<AppMenuItemDto[]> {
    const rows = await this.db
      .select()
      .from(appMenuItems)
      .where(and(eq(appMenuItems.isVisible, true), isNull(appMenuItems.deletedAt)))
      .orderBy(asc(appMenuItems.screen), asc(appMenuItems.sortOrder), asc(appMenuItems.createdAt));
    return rows.map((r) => this.toDto(r));
  }
}
