import { BadRequestException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { DATABASE_CONNECTION, type Database } from "@common/database/database.module";
import { colocOffers, type ColocOffer } from "../entities/coloc-offer.schema";
import type { ColocOfferDto, ColocOfferInputDto, UpdateColocOfferAdminDto } from "../dto/coloc.dto";

export function toOfferDto(o: ColocOffer): ColocOfferDto {
  return {
    id: o.id,
    places: o.places,
    availableFrom: o.availableFrom,
    kind: o.kind,
    createdAt: o.createdAt.toISOString(),
  };
}

const isOpen = and(isNull(colocOffers.closedAt), isNull(colocOffers.deletedAt));

/**
 * Coloc offers (GENERAL-142): "on cherche n colocs pour le X". Live as soon as
 * the owner publishes, closed only by the owner or the BDE, never by a date:
 * whether a rotation is still open is the owner's call.
 */
@Injectable()
export class ColocOffersService {
  constructor(@Inject(DATABASE_CONNECTION) private readonly db: Database) {}

  private async openFor(colocId: string): Promise<ColocOffer | null> {
    const [row] = await this.db
      .select()
      .from(colocOffers)
      .where(and(eq(colocOffers.colocId, colocId), isOpen))
      .limit(1);
    return row ?? null;
  }

  /** The open offer per coloc, for the list and detail endpoints. */
  async openOffersFor(colocIds: string[]): Promise<Map<string, ColocOfferDto>> {
    if (colocIds.length === 0) return new Map();
    const rows = await this.db
      .select()
      .from(colocOffers)
      .where(and(inArray(colocOffers.colocId, colocIds), isOpen));
    return new Map(rows.map((r) => [r.colocId, toOfferDto(r)]));
  }

  /** Publish or edit the coloc's offer: there is at most one open at a time. */
  async upsert(colocId: string, input: ColocOfferInputDto, userId: string): Promise<void> {
    const fields = { places: input.places, availableFrom: input.availableFrom, kind: input.kind };
    const open = await this.openFor(colocId);
    if (open) {
      await this.db
        .update(colocOffers)
        .set({ ...fields, updatedAt: new Date() })
        .where(eq(colocOffers.id, open.id));
      return;
    }
    try {
      await this.db.insert(colocOffers).values({ ...fields, colocId, createdBy: userId });
    } catch (err) {
      if ((err as { code?: string }).code === "23505") {
        throw new BadRequestException("Une annonce est déjà en ligne pour cette coloc.");
      }
      throw err;
    }
  }

  async close(colocId: string, userId: string): Promise<void> {
    const [row] = await this.db
      .update(colocOffers)
      .set({ closedAt: new Date(), closedBy: userId, updatedAt: new Date() })
      .where(and(eq(colocOffers.colocId, colocId), isOpen))
      .returning({ id: colocOffers.id });
    if (!row) throw new NotFoundException("Aucune annonce en ligne pour cette coloc.");
  }

  /** BDE edit of the open offer, immediate. */
  async adminUpdate(colocId: string, patch: UpdateColocOfferAdminDto): Promise<void> {
    const set: Partial<typeof colocOffers.$inferInsert> = { updatedAt: new Date() };
    if (patch.places !== undefined) set.places = patch.places;
    if (patch.availableFrom !== undefined) set.availableFrom = patch.availableFrom;
    if (patch.kind !== undefined) set.kind = patch.kind;
    const [row] = await this.db
      .update(colocOffers)
      .set(set)
      .where(and(eq(colocOffers.colocId, colocId), isOpen))
      .returning({ id: colocOffers.id });
    if (!row) throw new NotFoundException("Aucune annonce en ligne pour cette coloc.");
  }

  /** BDE removal: unlike a close, the offer leaves no trace in the owner's history. */
  async adminDelete(colocId: string): Promise<void> {
    const [row] = await this.db
      .update(colocOffers)
      .set({ deletedAt: new Date(), updatedAt: new Date() })
      .where(and(eq(colocOffers.colocId, colocId), isOpen))
      .returning({ id: colocOffers.id });
    if (!row) throw new NotFoundException("Aucune annonce en ligne pour cette coloc.");
  }
}
