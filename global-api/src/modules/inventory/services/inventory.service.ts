import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { and, asc, count, eq, inArray, isNull, sql, type SQL } from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";
import type { ReadStream } from "node:fs";
import { DATABASE_CONNECTION, type Database } from "@common/database/database.module";
import { AuditService, type AuditTrailRow } from "@common/audit/audit.service";
import { FilesService } from "@common/files/files.service";
import { bdePoles } from "@modules/bde/entities/bde-pole.schema";
import { BdePolesService } from "@modules/bde/services/bde-poles.service";
import { BdePoleListStatus } from "@modules/bde/dto/bde-pole.dto";
import { EventsService } from "@modules/events/services/events.service";
import {
  inventoryCategories,
  inventoryItemVariants,
  inventoryItems,
  inventoryReservationLines,
  inventoryReservations,
  storageLocations,
  type InventoryCategory,
  type StorageLocation,
} from "../entities/inventory.schema";
import {
  AC_INVENTORY_PHOTO_PREFIX,
  INVENTORY_PHOTO_PREFIX,
  type CreateInventoryItemDto,
  type CreateInventoryVariantDto,
  type CreateStorageLocationDto,
  type InventoryItemView,
  type InventoryOptions,
  type InventoryVariantView,
  type SharedInventoryItemView,
  type UpdateInventoryItemDto,
  type UpdateStorageLocationDto,
} from "../dto/inventory.dto";

export const INVENTORY_ITEM_ENTITY = "inventory_item";

/**
 * Whose inventory a call works on (GENERAL-186): null is the BDE's, an org id
 * that A&C's own. Every read and write below is filtered by it, so a row of
 * another scope reads as not found.
 */
export type InventoryScope = string | null;

/** The BDE's inventory, which the BDE controllers always pass. */
export const BDE_SCOPE: InventoryScope = null;

/** The scope filter on an `org_id` column. The BDE's is `IS NULL`, never omitted. */
const inScope = (column: PgColumn, scope: InventoryScope): SQL =>
  scope ? eq(column, scope) : isNull(column);

/** The route that serves a scope's photos, which is what its items store. */
const photoPrefix = (scope: InventoryScope) =>
  scope ? AC_INVENTORY_PHOTO_PREFIX : INVENTORY_PHOTO_PREFIX;

/** Trimmed text, `null` for blank. `undefined` stays undefined (field not sent). */
function text(value: string | null | undefined): string | null | undefined {
  if (value === undefined) return undefined;
  return value?.trim() || null;
}

function requiredText(value: string | null | undefined, label: string): string {
  const trimmed = value?.trim();
  if (!trimmed) throw new BadRequestException(`${label} est obligatoire.`);
  return trimmed;
}

/**
 * Notes, plus the description an older client still sends (items lost the field
 * in 0133). Appended after a blank line, so nothing typed there is dropped.
 */
export function withLegacyDescription(
  notes: string | null,
  description: string | null | undefined,
): string | null {
  const extra = description?.trim();
  if (!extra) return notes;
  return notes ? `${notes}\n\n${extra}` : extra;
}

function uniqueCategoryError(err: unknown): unknown {
  return (err as { code?: string }).code === "23505"
    ? new ConflictException("Cette catégorie existe déjà.")
    : err;
}

function uniqueVariantError(err: unknown, label: string | null): unknown {
  return (err as { code?: string }).code === "23505"
    ? new ConflictException(`Cet objet a déjà un format « ${label ?? ""} ».`)
    : err;
}

/** How an item reads in a message: its name, plus the format when it has a label. */
export function itemLabel(name: string, format: string | null): string {
  return format ? `${name} ${format}` : name;
}

/**
 * The formats to create an item with, trimmed and checked: an item made the old
 * way (`quantity` only) gets one unlabelled format, several formats each need a
 * distinct label.
 */
export function initialVariants(
  dto: Pick<CreateInventoryItemDto, "quantity" | "variants">,
): { label: string | null; quantity: number }[] {
  const variants = (dto.variants ?? [{ label: null, quantity: dto.quantity ?? 0 }]).map((v) => ({
    label: v.label?.trim() || null,
    quantity: v.quantity,
  }));
  if (variants.length > 1) {
    if (variants.some((v) => !v.label)) {
      throw new BadRequestException("Donne un nom à chaque format.");
    }
    const labels = new Set(variants.map((v) => v.label!.toLowerCase()));
    if (labels.size !== variants.length) {
      throw new BadRequestException("Deux formats portent le même nom.");
    }
  }
  return variants;
}

const itemView = {
  id: inventoryItems.id,
  name: inventoryItems.name,
  // The column is gone (0133); the key stays for app builds that still parse it.
  description: sql<null>`NULL`,
  // From the join, so a deleted category reads as none.
  categoryId: inventoryCategories.id,
  category: inventoryCategories.name,
  photoUrl: inventoryItems.photoUrl,
  spot: inventoryItems.spot,
  notes: inventoryItems.notes,
  ownerPoleId: inventoryItems.ownerPoleId,
  ownerPoleName: bdePoles.name,
  storageLocationId: inventoryItems.storageLocationId,
  storageLocationName: storageLocations.name,
  visibleToAc: inventoryItems.visibleToAc,
  createdAt: inventoryItems.createdAt,
  updatedAt: inventoryItems.updatedAt,
};

/**
 * The inventories: the BDE's, and each A&C's own (GENERAL-186), storage
 * locations, categories and the items in them. Access is decided before any of
 * this runs: InventoryAccessGuard on the BDE controllers, the org's `inventory`
 * level on the my-org one, which passes the session's org as the scope.
 */
@Injectable()
export class InventoryService {
  constructor(
    @Inject(DATABASE_CONNECTION) private readonly db: Database,
    private readonly files: FilesService,
    private readonly audit: AuditService,
    private readonly poles: BdePolesService,
    private readonly events: EventsService,
  ) {}

  // ── items ───────────────────────────────────────────────────────────────────

  async listItems(scope: InventoryScope): Promise<InventoryItemView[]> {
    return this.withVariants(
      await this.itemQuery()
        .where(and(isNull(inventoryItems.deletedAt), inScope(inventoryItems.orgId, scope)))
        .orderBy(asc(inventoryItems.name)),
    );
  }

  async findItem(id: string, scope: InventoryScope): Promise<InventoryItemView> {
    const [row] = await this.withVariants(
      await this.itemQuery()
        .where(
          and(
            eq(inventoryItems.id, id),
            isNull(inventoryItems.deletedAt),
            inScope(inventoryItems.orgId, scope),
          ),
        )
        .limit(1),
    );
    if (!row) throw new NotFoundException("Objet introuvable.");
    return row;
  }

  async createItem(
    dto: CreateInventoryItemDto,
    actorId: string,
    scope: InventoryScope,
  ): Promise<InventoryItemView> {
    const variants = initialVariants(dto);
    assertPhoto(dto.photoUrl, scope);
    await this.assertLocation(dto.storageLocationId, scope);
    await this.assertPole(dto.ownerPoleId, scope);
    assertVisibleToAc(dto.visibleToAc, scope);
    const categoryId = await this.resolveCategory(dto, scope);
    const id = await this.db.transaction(async (tx) => {
      const [row] = await tx
        .insert(inventoryItems)
        .values({
          orgId: scope,
          name: requiredText(dto.name, "Le nom"),
          categoryId: categoryId ?? null,
          photoUrl: dto.photoUrl ?? null,
          spot: text(dto.spot) ?? null,
          notes: withLegacyDescription(text(dto.notes) ?? null, dto.description),
          ownerPoleId: dto.ownerPoleId ?? null,
          visibleToAc: dto.visibleToAc ?? false,
          storageLocationId: dto.storageLocationId,
          createdBy: actorId,
        })
        .returning({ id: inventoryItems.id });
      await tx
        .insert(inventoryItemVariants)
        .values(variants.map((v) => ({ ...v, itemId: row.id })));
      return row.id;
    });
    return this.findItem(id, scope);
  }

  async updateItem(
    id: string,
    dto: UpdateInventoryItemDto,
    scope: InventoryScope,
  ): Promise<InventoryItemView> {
    const current = await this.findItem(id, scope);
    assertPhoto(dto.photoUrl, scope);
    if (dto.storageLocationId !== undefined) {
      if (dto.storageLocationId === null) {
        throw new BadRequestException("L'emplacement est obligatoire.");
      }
      await this.assertLocation(dto.storageLocationId, scope);
    }
    if (dto.ownerPoleId !== undefined) await this.assertPole(dto.ownerPoleId, scope);
    assertVisibleToAc(dto.visibleToAc, scope);
    const categoryId = await this.resolveCategory(dto, scope);
    await this.db
      .update(inventoryItems)
      .set({
        ...(dto.name !== undefined && { name: requiredText(dto.name, "Le nom") }),
        ...(categoryId !== undefined && { categoryId }),
        ...(dto.photoUrl !== undefined && { photoUrl: dto.photoUrl ?? null }),
        ...(dto.spot !== undefined && { spot: text(dto.spot) }),
        ...((dto.notes !== undefined || text(dto.description)) && {
          notes: withLegacyDescription(
            dto.notes !== undefined ? (text(dto.notes) ?? null) : current.notes,
            dto.description,
          ),
        }),
        ...(dto.ownerPoleId !== undefined && { ownerPoleId: dto.ownerPoleId }),
        ...(dto.visibleToAc !== undefined && { visibleToAc: dto.visibleToAc }),
        ...(dto.storageLocationId && { storageLocationId: dto.storageLocationId }),
        updatedAt: new Date(),
      })
      .where(eq(inventoryItems.id, id));
    return this.findItem(id, scope);
  }

  /**
   * The only way a quantity moves outside a reservation close. One atomic UPDATE
   * on the format, so two members tapping +1 at once both count, and the CHECK
   * cannot be raced below zero. Audited on the item with old AND new and the
   * format: the interceptor would only see `{ delta }`.
   *
   * `variantId` null is the route of app builds made before formats: it moves
   * the item's single format, and is refused on an item that has several.
   */
  async adjustQuantity(
    id: string,
    variantId: string | null,
    delta: number,
    actorId: string,
    scope: InventoryScope,
  ): Promise<InventoryItemView> {
    const item = await this.findItem(id, scope);
    if (!variantId && item.variants.length > 1) {
      throw new BadRequestException(
        "Cet objet a plusieurs formats. Mets à jour l'application pour modifier son stock.",
      );
    }
    const variant = variantId ? item.variants.find((v) => v.id === variantId) : item.variants[0];
    if (!variant) throw new NotFoundException("Format introuvable.");
    const [row] = await this.db
      .update(inventoryItemVariants)
      .set({
        quantity: sql`${inventoryItemVariants.quantity} + ${delta}`,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(inventoryItemVariants.id, variant.id),
          isNull(inventoryItemVariants.deletedAt),
          sql`${inventoryItemVariants.quantity} + ${delta} >= 0`,
        ),
      )
      .returning({ quantity: inventoryItemVariants.quantity });
    if (!row) {
      const [current] = await this.db
        .select({ quantity: inventoryItemVariants.quantity })
        .from(inventoryItemVariants)
        .where(eq(inventoryItemVariants.id, variant.id));
      throw new BadRequestException(
        `Stock insuffisant : il reste ${current?.quantity ?? 0} « ${itemLabel(item.name, variant.label)} », impossible d'en retirer ${-delta}.`,
      );
    }
    await this.touch(id);
    await this.audit.record({
      userId: actorId,
      entityType: INVENTORY_ITEM_ENTITY,
      entityId: id,
      action: "UPDATE",
      changes: {
        quantity: { old: row.quantity - delta, new: row.quantity },
        format: variant.label,
      },
    });
    return this.findItem(id, scope);
  }

  // ── formats ─────────────────────────────────────────────────────────────────

  /**
   * Add a format to an item. Its existing single format must carry a label
   * first, so an item never has an unlabelled format next to a labelled one.
   */
  async addVariant(
    id: string,
    dto: CreateInventoryVariantDto,
    actorId: string,
    scope: InventoryScope,
  ): Promise<InventoryItemView> {
    const item = await this.findItem(id, scope);
    const label = requiredText(dto.label, "Le nom du format");
    if (item.variants.some((v) => !v.label)) {
      throw new BadRequestException(
        "Donne d'abord un nom au format existant, puis ajoute le suivant.",
      );
    }
    try {
      await this.db
        .insert(inventoryItemVariants)
        .values({ itemId: id, label, quantity: dto.quantity });
    } catch (err) {
      throw uniqueVariantError(err, label);
    }
    await this.touch(id);
    await this.audit.record({
      userId: actorId,
      entityType: INVENTORY_ITEM_ENTITY,
      entityId: id,
      action: "UPDATE",
      changes: { formatAdded: { label, quantity: dto.quantity } },
    });
    return this.findItem(id, scope);
  }

  /** Rename a format. Only an item's single format may lose its label. */
  async renameVariant(
    id: string,
    variantId: string,
    rawLabel: string | null | undefined,
    actorId: string,
    scope: InventoryScope,
  ): Promise<InventoryItemView> {
    const item = await this.findItem(id, scope);
    const variant = item.variants.find((v) => v.id === variantId);
    if (!variant) throw new NotFoundException("Format introuvable.");
    const label = rawLabel?.trim() || null;
    if (!label && item.variants.length > 1) {
      throw new BadRequestException(
        "Chaque format a besoin d'un nom quand l'objet en a plusieurs.",
      );
    }
    if (label === variant.label) return item;
    try {
      await this.db
        .update(inventoryItemVariants)
        .set({ label, updatedAt: new Date() })
        .where(eq(inventoryItemVariants.id, variantId));
    } catch (err) {
      throw uniqueVariantError(err, label);
    }
    await this.touch(id);
    await this.audit.record({
      userId: actorId,
      entityType: INVENTORY_ITEM_ENTITY,
      entityId: id,
      action: "UPDATE",
      changes: { formatRenamed: { old: variant.label, new: label } },
    });
    return this.findItem(id, scope);
  }

  /** Soft delete a format, never the last one, never one held by an open reservation. */
  async removeVariant(
    id: string,
    variantId: string,
    actorId: string,
    scope: InventoryScope,
  ): Promise<InventoryItemView> {
    const item = await this.findItem(id, scope);
    const variant = item.variants.find((v) => v.id === variantId);
    if (!variant) throw new NotFoundException("Format introuvable.");
    if (item.variants.length === 1) {
      throw new ConflictException(
        "C'est le dernier format de cet objet. Supprime l'objet à la place.",
      );
    }
    if (await this.isHeld(eq(inventoryReservationLines.variantId, variantId))) {
      throw new ConflictException(
        "Ce format est dans une réservation en cours. Clôture-la ou annule-la avant de le supprimer.",
      );
    }
    await this.db
      .update(inventoryItemVariants)
      .set({ deletedAt: new Date(), updatedAt: new Date() })
      .where(eq(inventoryItemVariants.id, variantId));
    await this.touch(id);
    await this.audit.record({
      userId: actorId,
      entityType: INVENTORY_ITEM_ENTITY,
      entityId: id,
      action: "UPDATE",
      changes: { formatRemoved: { label: variant.label, quantity: variant.quantity } },
    });
    return this.findItem(id, scope);
  }

  async removeItem(id: string, scope: InventoryScope): Promise<{ id: string }> {
    await this.findItem(id, scope);
    if (await this.isHeld(eq(inventoryItemVariants.itemId, id))) {
      throw new ConflictException(
        "Cet objet est dans une réservation en cours. Clôture-la ou annule-la avant de le supprimer.",
      );
    }
    await this.db
      .update(inventoryItems)
      .set({ deletedAt: new Date(), updatedAt: new Date() })
      .where(eq(inventoryItems.id, id));
    return { id };
  }

  async history(id: string, scope: InventoryScope): Promise<AuditTrailRow[]> {
    await this.findItem(id, scope);
    return this.audit.trailOf(INVENTORY_ITEM_ENTITY, id);
  }

  /** What the forms and filters pick from. An A&C has no pôles and no reservations. */
  async options(scope: InventoryScope): Promise<InventoryOptions> {
    const [locations, poles, categories, upcoming] = await Promise.all([
      this.listLocations(scope),
      scope ? [] : this.poles.list(BdePoleListStatus.ACTIVE),
      this.listCategories(scope),
      scope ? [] : this.events.listUpcomingBdeEvents(),
    ]);
    return {
      locations: locations.map((l) => ({ id: l.id, name: l.name, notes: l.notes })),
      poles: poles.map((p) => ({ id: p.id, name: p.name })),
      categories: categories.map((c) => c.name),
      categoryList: categories.map((c) => ({ id: c.id, name: c.name })),
      events: upcoming,
    };
  }

  /**
   * The BDE items flagged for the A&Cs (GENERAL-187), in the reduced view they
   * get: the same list for every org, read-only, photos on the A&C route.
   */
  async listSharedWithAc(): Promise<SharedInventoryItemView[]> {
    const rows = await this.db
      .select({
        id: inventoryItems.id,
        name: inventoryItems.name,
        category: inventoryCategories.name,
        photoUrl: inventoryItems.photoUrl,
      })
      .from(inventoryItems)
      // Deleted-filter in ON, as in itemQuery: a deleted category reads as none.
      .leftJoin(
        inventoryCategories,
        and(
          eq(inventoryCategories.id, inventoryItems.categoryId),
          isNull(inventoryCategories.deletedAt),
        ),
      )
      .where(
        and(
          isNull(inventoryItems.deletedAt),
          inScope(inventoryItems.orgId, BDE_SCOPE),
          eq(inventoryItems.visibleToAc, true),
        ),
      )
      .orderBy(asc(inventoryItems.name));
    return (await this.withVariants(rows)).map((r) => ({
      ...r,
      photoUrl: r.photoUrl?.startsWith(INVENTORY_PHOTO_PREFIX)
        ? AC_INVENTORY_PHOTO_PREFIX + r.photoUrl.slice(INVENTORY_PHOTO_PREFIX.length)
        : null,
      variants: r.variants.map((v) => ({ label: v.label, quantity: v.quantity })),
    }));
  }

  // ── photos ──────────────────────────────────────────────────────────────────

  async uploadPhoto(
    file: Express.Multer.File | undefined,
    scope: InventoryScope,
  ): Promise<{ url: string }> {
    if (!file) throw new BadRequestException("Aucun fichier reçu.");
    const stored = await this.files.saveFile("inventory", file, "image");
    return { url: `${photoPrefix(scope)}${stored.filename}` };
  }

  /**
   * A photo an item holds, live or deleted, is served in that item's scope only:
   * deleting an item must not free its photo for every scope. One no item ever
   * held (just uploaded, which the dashboard form previews before saving) goes to
   * whoever has its unguessable name, as every photo did before scopes. A live
   * BDE item shown to the A&Cs (GENERAL-187) also lends its photo to their route.
   */
  async openPhoto(filename: string, scope: InventoryScope): Promise<ReadStream> {
    const holders = await this.db
      .select({
        orgId: inventoryItems.orgId,
        photoUrl: inventoryItems.photoUrl,
        visibleToAc: inventoryItems.visibleToAc,
        deletedAt: inventoryItems.deletedAt,
      })
      .from(inventoryItems)
      .where(
        inArray(inventoryItems.photoUrl, [
          `${INVENTORY_PHOTO_PREFIX}${filename}`,
          `${AC_INVENTORY_PHOTO_PREFIX}${filename}`,
        ]),
      );
    const mine = `${photoPrefix(scope)}${filename}`;
    const bde = `${INVENTORY_PHOTO_PREFIX}${filename}`;
    const allowed = holders.some(
      (h) =>
        (h.orgId === scope && h.photoUrl === mine) ||
        (scope !== BDE_SCOPE &&
          h.orgId === null &&
          h.visibleToAc &&
          h.deletedAt === null &&
          h.photoUrl === bde),
    );
    if (holders.length > 0 && !allowed) throw new NotFoundException("Photo introuvable.");
    return this.files.openBucketStream("inventory", filename);
  }

  // ── storage locations ───────────────────────────────────────────────────────

  async listLocations(scope: InventoryScope): Promise<StorageLocation[]> {
    return this.db
      .select()
      .from(storageLocations)
      .where(and(isNull(storageLocations.deletedAt), inScope(storageLocations.orgId, scope)))
      .orderBy(asc(storageLocations.name));
  }

  async createLocation(
    dto: CreateStorageLocationDto,
    scope: InventoryScope,
  ): Promise<StorageLocation> {
    const [row] = await this.db
      .insert(storageLocations)
      .values({
        orgId: scope,
        name: requiredText(dto.name, "Le nom"),
        notes: text(dto.notes) ?? null,
      })
      .returning();
    return row;
  }

  async updateLocation(
    id: string,
    dto: UpdateStorageLocationDto,
    scope: InventoryScope,
  ): Promise<StorageLocation> {
    await this.assertLocation(id, scope);
    const [row] = await this.db
      .update(storageLocations)
      .set({
        ...(dto.name !== undefined && { name: requiredText(dto.name, "Le nom") }),
        ...(dto.notes !== undefined && { notes: text(dto.notes) }),
        updatedAt: new Date(),
      })
      .where(eq(storageLocations.id, id))
      .returning();
    return row;
  }

  async removeLocation(id: string, scope: InventoryScope): Promise<{ id: string }> {
    await this.assertLocation(id, scope);
    const [{ n }] = await this.db
      .select({ n: count() })
      .from(inventoryItems)
      .where(and(eq(inventoryItems.storageLocationId, id), isNull(inventoryItems.deletedAt)));
    if (n > 0) {
      throw new ConflictException(
        `Cet emplacement contient encore ${n} objet(s). Déplace-les avant de le supprimer.`,
      );
    }
    await this.db
      .update(storageLocations)
      .set({ deletedAt: new Date(), updatedAt: new Date() })
      .where(eq(storageLocations.id, id));
    return { id };
  }

  // ── categories ──────────────────────────────────────────────────────────────

  async listCategories(scope: InventoryScope): Promise<InventoryCategory[]> {
    return this.db
      .select()
      .from(inventoryCategories)
      .where(and(isNull(inventoryCategories.deletedAt), inScope(inventoryCategories.orgId, scope)))
      .orderBy(asc(sql`lower(${inventoryCategories.name})`));
  }

  async createCategory(name: string, scope: InventoryScope): Promise<InventoryCategory> {
    try {
      const [row] = await this.db
        .insert(inventoryCategories)
        .values({ orgId: scope, name: requiredText(name, "Le nom") })
        .returning();
      return row;
    } catch (err) {
      throw uniqueCategoryError(err);
    }
  }

  async renameCategory(
    id: string,
    name: string,
    scope: InventoryScope,
  ): Promise<InventoryCategory> {
    await this.assertCategory(id, scope);
    try {
      const [row] = await this.db
        .update(inventoryCategories)
        .set({ name: requiredText(name, "Le nom"), updatedAt: new Date() })
        .where(eq(inventoryCategories.id, id))
        .returning();
      return row;
    } catch (err) {
      throw uniqueCategoryError(err);
    }
  }

  /** Soft delete: its items keep the id and read as "Sans catégorie" through the join. */
  async removeCategory(id: string, scope: InventoryScope): Promise<{ id: string }> {
    await this.assertCategory(id, scope);
    await this.db
      .update(inventoryCategories)
      .set({ deletedAt: new Date(), updatedAt: new Date() })
      .where(eq(inventoryCategories.id, id));
    return { id };
  }

  // ── internals ───────────────────────────────────────────────────────────────

  /**
   * The category to store: `categoryId` when sent (null clears it), else the
   * deprecated free text of older app builds matched by name, else untouched.
   */
  private async resolveCategory(
    dto: { categoryId?: string | null; category?: string | null },
    scope: InventoryScope,
  ): Promise<string | null | undefined> {
    if (dto.categoryId !== undefined) {
      if (dto.categoryId) await this.assertCategory(dto.categoryId, scope);
      return dto.categoryId;
    }
    if (dto.category === undefined) return undefined;
    const name = dto.category?.trim();
    if (!name) return null;
    const [row] = await this.db
      .select({ id: inventoryCategories.id })
      .from(inventoryCategories)
      .where(
        and(
          sql`lower(${inventoryCategories.name}) = lower(${name})`,
          isNull(inventoryCategories.deletedAt),
          inScope(inventoryCategories.orgId, scope),
        ),
      )
      .limit(1);
    return row?.id ?? null;
  }

  private async assertCategory(id: string, scope: InventoryScope): Promise<void> {
    const [row] = await this.db
      .select({ id: inventoryCategories.id })
      .from(inventoryCategories)
      .where(
        and(
          eq(inventoryCategories.id, id),
          isNull(inventoryCategories.deletedAt),
          inScope(inventoryCategories.orgId, scope),
        ),
      )
      .limit(1);
    if (!row) throw new NotFoundException("Catégorie introuvable.");
  }

  /** Whether an ACTIVE reservation holds a line matching `where` (on lines or their format). */
  private async isHeld(where: SQL): Promise<boolean> {
    const [held] = await this.db
      .select({ id: inventoryReservationLines.id })
      .from(inventoryReservationLines)
      .innerJoin(
        inventoryItemVariants,
        eq(inventoryItemVariants.id, inventoryReservationLines.variantId),
      )
      .innerJoin(
        inventoryReservations,
        eq(inventoryReservations.id, inventoryReservationLines.reservationId),
      )
      .where(
        and(
          where,
          eq(inventoryReservations.status, "ACTIVE"),
          isNull(inventoryReservations.deletedAt),
        ),
      )
      .limit(1);
    return !!held;
  }

  /** A format change is a change to the item: its `updatedAt` follows. */
  private async touch(id: string): Promise<void> {
    await this.db
      .update(inventoryItems)
      .set({ updatedAt: new Date() })
      .where(eq(inventoryItems.id, id));
  }

  /** The items with their live formats, oldest first, and the total quantity. */
  private async withVariants<T extends { id: string }>(
    rows: T[],
  ): Promise<(T & { quantity: number; variants: InventoryVariantView[] })[]> {
    if (rows.length === 0) return [];
    const variants = await this.db
      .select({
        id: inventoryItemVariants.id,
        itemId: inventoryItemVariants.itemId,
        label: inventoryItemVariants.label,
        quantity: inventoryItemVariants.quantity,
      })
      .from(inventoryItemVariants)
      .where(
        and(
          inArray(
            inventoryItemVariants.itemId,
            rows.map((r) => r.id),
          ),
          isNull(inventoryItemVariants.deletedAt),
        ),
      )
      // Formats created together share a timestamp: those go by name.
      .orderBy(
        asc(inventoryItemVariants.createdAt),
        asc(sql`lower(${inventoryItemVariants.label})`),
      );
    const byItem = new Map<string, InventoryVariantView[]>();
    for (const { itemId, ...v } of variants) {
      byItem.set(itemId, [...(byItem.get(itemId) ?? []), v]);
    }
    return rows.map((r) => {
      const own = byItem.get(r.id) ?? [];
      return { ...r, quantity: own.reduce((sum, v) => sum + v.quantity, 0), variants: own };
    });
  }

  private itemQuery() {
    return (
      this.db
        .select(itemView)
        .from(inventoryItems)
        .innerJoin(storageLocations, eq(storageLocations.id, inventoryItems.storageLocationId))
        // An archived pôle keeps its name here: it is still where the item came from.
        .leftJoin(bdePoles, eq(bdePoles.id, inventoryItems.ownerPoleId))
        // Deleted-filter in ON, not WHERE: an item whose category was deleted stays listed.
        .leftJoin(
          inventoryCategories,
          and(
            eq(inventoryCategories.id, inventoryItems.categoryId),
            isNull(inventoryCategories.deletedAt),
          ),
        )
        .$dynamic()
    );
  }

  private async assertLocation(id: string, scope: InventoryScope): Promise<void> {
    const [row] = await this.db
      .select({ id: storageLocations.id })
      .from(storageLocations)
      .where(
        and(
          eq(storageLocations.id, id),
          isNull(storageLocations.deletedAt),
          inScope(storageLocations.orgId, scope),
        ),
      )
      .limit(1);
    if (!row) throw new NotFoundException("Emplacement introuvable.");
  }

  /** Pôles are the BDE's: an A&C item has none. */
  private async assertPole(id: string | null | undefined, scope: InventoryScope): Promise<void> {
    if (!id) return;
    if (scope) throw new BadRequestException("Un objet d'organisation n'a pas de pôle.");
    await this.poles.findById(id); // 404 for an unknown pôle
  }
}

/** Only a BDE item can be shown to the A&Cs (GENERAL-187). */
function assertVisibleToAc(visible: boolean | undefined, scope: InventoryScope): void {
  if (visible && scope !== BDE_SCOPE) {
    throw new BadRequestException("Seul un objet du BDE peut être visible aux A&C.");
  }
}

/** A photo must come from its scope's upload route, the one that serves it. */
function assertPhoto(url: string | null | undefined, scope: InventoryScope): void {
  if (url && !url.startsWith(photoPrefix(scope))) {
    throw new BadRequestException("Cette photo ne vient pas de cet inventaire.");
  }
}
