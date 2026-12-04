import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { alias } from "drizzle-orm/pg-core";
import { and, asc, desc, eq, inArray, isNull, lt, sql, type SQL } from "drizzle-orm";
import { DATABASE_CONNECTION, type Database } from "@common/database/database.module";
import { AuditService } from "@common/audit/audit.service";
import { user } from "@common/auth/entities/user.schema";
import { bdePoles } from "@modules/bde/entities/bde-pole.schema";
import { BdePolesService } from "@modules/bde/services/bde-poles.service";
import { events } from "@modules/events/entities/event.schema";
import {
  inventoryItemVariants,
  inventoryItems,
  inventoryReservationLines,
  inventoryReservations,
} from "../entities/inventory.schema";
import type {
  CloseReservationDto,
  CreateReservationDto,
  ReservationLineView,
  ReservationView,
} from "../dto/inventory.dto";
import { INVENTORY_ITEM_ENTITY, itemLabel } from "./inventory.service";

const DAY = new Intl.DateTimeFormat("fr-FR", {
  day: "2-digit",
  month: "2-digit",
  timeZone: "Europe/Paris",
});

/** Who holds the biggest overlapping lock on an item, for the refusal message. */
export interface ConflictHolder {
  quantity: number;
  holderName: string | null;
  poleName: string | null;
  eventTitle: string | null;
  note: string | null;
}

/**
 * The refusal for an over-reservation. It names who holds the conflicting lock
 * so the two members can sort it out between themselves: the lock is hard, and
 * this is the only way past it.
 */
export function refusalMessage(
  itemName: string,
  available: number,
  start: Date,
  end: Date,
  holder: ConflictHolder | null,
): string {
  const range = `du ${DAY.format(start)} au ${DAY.format(end)}`;
  const head =
    available > 0
      ? `Plus que ${available} « ${itemName} » disponible(s) ${range}.`
      : `Plus aucun « ${itemName} » disponible ${range}.`;
  if (!holder) return head;
  const who = holder.holderName ?? "un membre";
  const team = holder.poleName ? ` (${holder.poleName})` : "";
  const what = holder.eventTitle ?? holder.note ?? "une autre réservation";
  return `${head} ${holder.quantity} réservé(s) par ${who}${team} pour ${what}. Rapproche-toi de ${who} pour t'arranger.`;
}

const creator = alias(user, "creator");
const closer = alias(user, "closer");

/**
 * Reservations of the BDE's inventory stock (GENERAL-148); an A&C's items are
 * never reserved (GENERAL-186). Access is decided before any of this runs, by
 * InventoryAccessGuard: anyone with the WRITE grant may reserve, close or
 * cancel, whatever the pôle.
 */
@Injectable()
export class InventoryReservationsService {
  constructor(
    @Inject(DATABASE_CONNECTION) private readonly db: Database,
    private readonly audit: AuditService,
    private readonly poles: BdePolesService,
  ) {}

  /**
   * An ACTIVE reservation overlapping [start, end). Past its `ends_at` and still
   * open it keeps locking until somebody closes it, so its end counts as
   * infinity: the real count is unknown until then.
   */
  private overlapping(start: Date, end: Date): SQL {
    return and(
      eq(inventoryReservations.status, "ACTIVE"),
      isNull(inventoryReservations.deletedAt),
      lt(inventoryReservations.startsAt, end),
      sql`(CASE WHEN ${inventoryReservations.endsAt} < now() THEN 'infinity'::timestamptz ELSE ${inventoryReservations.endsAt} END) > ${start}`,
    )!;
  }

  /**
   * Available quantity of every format over a range: stock minus overlapping
   * locks, keyed by format id. Item ids are keyed too, with the sum over their
   * formats, for app builds made before formats (GENERAL-185); the two never
   * collide, both being uuids.
   */
  async availability(start: Date, end: Date): Promise<Record<string, number>> {
    assertRange(start, end);
    const rows = await this.db
      .select({
        variantId: inventoryItemVariants.id,
        itemId: inventoryItemVariants.itemId,
        available: sql<number>`(${inventoryItemVariants.quantity} - coalesce(sum(${inventoryReservationLines.quantity}) FILTER (WHERE ${inventoryReservations.id} IS NOT NULL), 0))::int`,
      })
      .from(inventoryItemVariants)
      // The BDE's own stock: an A&C's items are never reserved (GENERAL-186).
      .innerJoin(
        inventoryItems,
        and(
          eq(inventoryItems.id, inventoryItemVariants.itemId),
          isNull(inventoryItems.deletedAt),
          isNull(inventoryItems.orgId),
        ),
      )
      .leftJoin(
        inventoryReservationLines,
        eq(inventoryReservationLines.variantId, inventoryItemVariants.id),
      )
      .leftJoin(
        inventoryReservations,
        and(
          eq(inventoryReservations.id, inventoryReservationLines.reservationId),
          this.overlapping(start, end),
        ),
      )
      .where(isNull(inventoryItemVariants.deletedAt))
      .groupBy(inventoryItemVariants.id);
    const result: Record<string, number> = {};
    for (const r of rows) {
      result[r.variantId] = r.available;
      result[r.itemId] = (result[r.itemId] ?? 0) + r.available;
    }
    return result;
  }

  async list(status: "ACTIVE" | "ALL" = "ACTIVE"): Promise<ReservationView[]> {
    return status === "ACTIVE"
      ? // Soonest first.
        this.views(
          eq(inventoryReservations.status, "ACTIVE"),
          asc(inventoryReservations.startsAt),
          1000,
        )
      : // History: newest first, bounded.
        this.views(undefined, desc(inventoryReservations.startsAt), 200);
  }

  async findOne(id: string): Promise<ReservationView> {
    const [found] = await this.views(
      eq(inventoryReservations.id, id),
      asc(inventoryReservations.id),
      1,
    );
    if (!found) throw new NotFoundException("Réservation introuvable.");
    return found;
  }

  private async views(
    where: SQL | undefined,
    order: SQL,
    limit: number,
  ): Promise<ReservationView[]> {
    const rows = await this.db
      .select({
        id: inventoryReservations.id,
        poleId: inventoryReservations.poleId,
        poleName: bdePoles.name,
        eventId: inventoryReservations.eventId,
        eventTitle: events.title,
        startsAt: inventoryReservations.startsAt,
        endsAt: inventoryReservations.endsAt,
        note: inventoryReservations.note,
        status: inventoryReservations.status,
        createdByName: creator.name,
        createdAt: inventoryReservations.createdAt,
        closedAt: inventoryReservations.closedAt,
        closedByName: closer.name,
      })
      .from(inventoryReservations)
      .leftJoin(bdePoles, eq(bdePoles.id, inventoryReservations.poleId))
      .leftJoin(events, eq(events.id, inventoryReservations.eventId))
      .leftJoin(creator, eq(creator.id, inventoryReservations.createdBy))
      .leftJoin(closer, eq(closer.id, inventoryReservations.closedBy))
      .where(and(isNull(inventoryReservations.deletedAt), where))
      .orderBy(order)
      .limit(limit);
    if (rows.length === 0) return [];

    const lines = await this.db
      .select({
        id: inventoryReservationLines.id,
        reservationId: inventoryReservationLines.reservationId,
        variantId: inventoryReservationLines.variantId,
        variantLabel: inventoryItemVariants.label,
        itemId: inventoryItemVariants.itemId,
        itemName: inventoryItems.name,
        itemPhotoUrl: inventoryItems.photoUrl,
        quantity: inventoryReservationLines.quantity,
        consumedQuantity: inventoryReservationLines.consumedQuantity,
      })
      .from(inventoryReservationLines)
      .innerJoin(
        inventoryItemVariants,
        eq(inventoryItemVariants.id, inventoryReservationLines.variantId),
      )
      .innerJoin(inventoryItems, eq(inventoryItems.id, inventoryItemVariants.itemId))
      .where(
        inArray(
          inventoryReservationLines.reservationId,
          rows.map((r) => r.id),
        ),
      )
      .orderBy(
        asc(inventoryItems.name),
        asc(inventoryItemVariants.createdAt),
        asc(sql`lower(${inventoryItemVariants.label})`),
      );
    const byReservation = new Map<string, ReservationLineView[]>();
    for (const { reservationId, ...line } of lines) {
      byReservation.set(reservationId, [...(byReservation.get(reservationId) ?? []), line]);
    }
    return rows.map((r) => ({ ...r, lines: byReservation.get(r.id) ?? [] }));
  }

  /**
   * Lock the formats' rows, check each against its overlapping locks, then
   * write. The row locks serialize two members reserving the same format at
   * once, and any stock change (which UPDATEs the row) waits for this to commit.
   */
  async create(dto: CreateReservationDto, actorId: string): Promise<ReservationView> {
    const start = new Date(dto.startsAt);
    const end = new Date(dto.endsAt);
    assertRange(start, end);
    const lines = await this.resolveLines(dto.lines);
    const variantIds = lines.map((l) => l.variantId);
    if (new Set(variantIds).size !== variantIds.length) {
      throw new BadRequestException("Un même objet apparaît deux fois dans la réservation.");
    }
    if (dto.poleId) await this.poles.findById(dto.poleId);
    if (dto.eventId) await this.assertEvent(dto.eventId);

    const id = await this.db.transaction(async (tx) => {
      const variants = await tx
        .select({
          id: inventoryItemVariants.id,
          name: inventoryItems.name,
          label: inventoryItemVariants.label,
          quantity: inventoryItemVariants.quantity,
        })
        .from(inventoryItemVariants)
        .innerJoin(inventoryItems, eq(inventoryItems.id, inventoryItemVariants.itemId))
        .where(
          and(
            inArray(inventoryItemVariants.id, variantIds),
            isNull(inventoryItemVariants.deletedAt),
            isNull(inventoryItems.deletedAt),
            // An A&C's format reads as not found, like any unknown one.
            isNull(inventoryItems.orgId),
          ),
        )
        .orderBy(asc(inventoryItemVariants.id))
        .for("update", { of: inventoryItemVariants });
      if (variants.length !== variantIds.length) throw new NotFoundException("Objet introuvable.");

      const locks = await tx
        .select({
          variantId: inventoryReservationLines.variantId,
          quantity: inventoryReservationLines.quantity,
          holderName: creator.name,
          poleName: bdePoles.name,
          eventTitle: events.title,
          note: inventoryReservations.note,
        })
        .from(inventoryReservationLines)
        .innerJoin(
          inventoryReservations,
          eq(inventoryReservations.id, inventoryReservationLines.reservationId),
        )
        .leftJoin(creator, eq(creator.id, inventoryReservations.createdBy))
        .leftJoin(bdePoles, eq(bdePoles.id, inventoryReservations.poleId))
        .leftJoin(events, eq(events.id, inventoryReservations.eventId))
        .where(
          and(
            inArray(inventoryReservationLines.variantId, variantIds),
            this.overlapping(start, end),
          ),
        );

      for (const line of lines) {
        const variant = variants.find((v) => v.id === line.variantId)!;
        const held = locks.filter((l) => l.variantId === variant.id);
        const available = variant.quantity - held.reduce((sum, l) => sum + l.quantity, 0);
        if (line.quantity > available) {
          const biggest = [...held].sort((a, b) => b.quantity - a.quantity)[0] ?? null;
          throw new ConflictException({
            code: "INVENTORY_UNAVAILABLE",
            message: refusalMessage(
              itemLabel(variant.name, variant.label),
              Math.max(available, 0),
              start,
              end,
              biggest,
            ),
          });
        }
      }

      const [reservation] = await tx
        .insert(inventoryReservations)
        .values({
          poleId: dto.poleId ?? null,
          eventId: dto.eventId ?? null,
          startsAt: start,
          endsAt: end,
          note: dto.note?.trim() || null,
          createdBy: actorId,
        })
        .returning({ id: inventoryReservations.id });
      await tx.insert(inventoryReservationLines).values(
        lines.map((l) => ({
          reservationId: reservation.id,
          variantId: l.variantId,
          quantity: l.quantity,
        })),
      );
      return reservation.id;
    });
    return this.findOne(id);
  }

  /**
   * Close with, per line, how many were used. Used units leave the stock in the
   * same transaction; the rest go back. Every stock change is audited on its item
   * with old and new, after commit, so a rolled-back close records nothing.
   */
  async close(id: string, dto: CloseReservationDto, actorId: string): Promise<ReservationView> {
    const changes = await this.db.transaction(async (tx) => {
      const [reservation] = await tx
        .select({ id: inventoryReservations.id, status: inventoryReservations.status })
        .from(inventoryReservations)
        .where(and(eq(inventoryReservations.id, id), isNull(inventoryReservations.deletedAt)))
        .for("update");
      if (!reservation) throw new NotFoundException("Réservation introuvable.");
      assertActive(reservation.status);

      const lines = await tx
        .select({
          id: inventoryReservationLines.id,
          variantId: inventoryReservationLines.variantId,
          variantLabel: inventoryItemVariants.label,
          itemId: inventoryItemVariants.itemId,
          itemName: inventoryItems.name,
          quantity: inventoryReservationLines.quantity,
        })
        .from(inventoryReservationLines)
        .innerJoin(
          inventoryItemVariants,
          eq(inventoryItemVariants.id, inventoryReservationLines.variantId),
        )
        .innerJoin(inventoryItems, eq(inventoryItems.id, inventoryItemVariants.itemId))
        .where(eq(inventoryReservationLines.reservationId, id));
      const given = new Map(dto.lines.map((l) => [l.lineId, l.consumedQuantity]));
      if (
        given.size !== dto.lines.length ||
        given.size !== lines.length ||
        lines.some((l) => !given.has(l.id))
      ) {
        throw new BadRequestException("Indique l'utilisé pour chaque objet de la réservation.");
      }

      const stockChanges: { itemId: string; format: string | null; old: number; new: number }[] =
        [];
      for (const line of lines) {
        const used = given.get(line.id)!;
        const name = itemLabel(line.itemName, line.variantLabel);
        if (used > line.quantity) {
          throw new BadRequestException(
            `« ${name} » : ${used} utilisé(s) pour ${line.quantity} réservé(s). Le surplus se corrige sur le stock de l'objet.`,
          );
        }
        await tx
          .update(inventoryReservationLines)
          .set({ consumedQuantity: used, updatedAt: new Date() })
          .where(eq(inventoryReservationLines.id, line.id));
        if (used === 0) continue;
        const [row] = await tx
          .update(inventoryItemVariants)
          .set({
            quantity: sql`${inventoryItemVariants.quantity} - ${used}`,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(inventoryItemVariants.id, line.variantId),
              sql`${inventoryItemVariants.quantity} - ${used} >= 0`,
            ),
          )
          .returning({ quantity: inventoryItemVariants.quantity });
        if (!row) {
          throw new BadRequestException(
            `Le stock de « ${name} » est déjà plus bas que ${used}. Corrige d'abord son stock, puis clôture.`,
          );
        }
        await tx
          .update(inventoryItems)
          .set({ updatedAt: new Date() })
          .where(eq(inventoryItems.id, line.itemId));
        stockChanges.push({
          itemId: line.itemId,
          format: line.variantLabel,
          old: row.quantity + used,
          new: row.quantity,
        });
      }

      await tx
        .update(inventoryReservations)
        .set({ status: "CLOSED", closedAt: new Date(), closedBy: actorId, updatedAt: new Date() })
        .where(eq(inventoryReservations.id, id));
      return stockChanges;
    });

    for (const change of changes) {
      await this.audit.record({
        userId: actorId,
        entityType: INVENTORY_ITEM_ENTITY,
        entityId: change.itemId,
        action: "UPDATE",
        changes: {
          quantity: { old: change.old, new: change.new },
          format: change.format,
          reservationId: id,
        },
      });
    }
    return this.findOne(id);
  }

  async cancel(id: string, actorId: string): Promise<ReservationView> {
    const [row] = await this.db
      .update(inventoryReservations)
      .set({ status: "CANCELLED", closedAt: new Date(), closedBy: actorId, updatedAt: new Date() })
      .where(
        and(
          eq(inventoryReservations.id, id),
          isNull(inventoryReservations.deletedAt),
          eq(inventoryReservations.status, "ACTIVE"),
        ),
      )
      .returning({ id: inventoryReservations.id });
    if (!row) {
      const existing = await this.findOne(id); // 404 when it is not there at all
      assertActive(existing.status);
    }
    return this.findOne(id);
  }

  /**
   * Each line's format. A line sent by itemId (app builds made before formats)
   * takes the item's single format, and is refused for an item with several.
   */
  private async resolveLines(
    lines: CreateReservationDto["lines"],
  ): Promise<{ variantId: string; quantity: number }[]> {
    const itemIds = lines.filter((l) => !l.variantId).map((l) => l.itemId!);
    const variants =
      itemIds.length === 0
        ? []
        : await this.db
            .select({
              id: inventoryItemVariants.id,
              itemId: inventoryItemVariants.itemId,
              itemName: inventoryItems.name,
            })
            .from(inventoryItemVariants)
            .innerJoin(inventoryItems, eq(inventoryItems.id, inventoryItemVariants.itemId))
            .where(
              and(
                inArray(inventoryItemVariants.itemId, itemIds),
                isNull(inventoryItemVariants.deletedAt),
                isNull(inventoryItems.deletedAt),
                isNull(inventoryItems.orgId),
              ),
            );
    return lines.map((line) => {
      if (line.variantId) return { variantId: line.variantId, quantity: line.quantity };
      const own = variants.filter((v) => v.itemId === line.itemId);
      if (own.length === 0) throw new NotFoundException("Objet introuvable.");
      if (own.length > 1) {
        throw new BadRequestException(
          `« ${own[0].itemName} » a plusieurs formats. Mets à jour l'application pour le réserver.`,
        );
      }
      return { variantId: own[0].id, quantity: line.quantity };
    });
  }

  private async assertEvent(eventId: string): Promise<void> {
    const [row] = await this.db
      .select({ id: events.id })
      .from(events)
      .where(and(eq(events.id, eventId), isNull(events.deletedAt)))
      .limit(1);
    if (!row) throw new NotFoundException("Événement introuvable.");
  }
}

function assertRange(start: Date, end: Date): void {
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
    throw new BadRequestException("Les dates ne sont pas valides.");
  }
  if (end <= start) throw new BadRequestException("La fin doit être après le début.");
}

function assertActive(status: string): void {
  if (status === "CLOSED") throw new ConflictException("Cette réservation est déjà clôturée.");
  if (status === "CANCELLED") throw new ConflictException("Cette réservation a été annulée.");
}
