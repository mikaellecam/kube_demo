/**
 * Pure helpers for the jsonb `offers` array on a partner (mirrors
 * `contacts/services/contact-fields.ts`). Two jobs, deliberately split:
 *
 *  - `normalizePartnerOffers` sanitises a BDE-authored array before it is stored:
 *    assigns stable ids, trims, enforces size caps, drops offers with no label,
 *    and refuses a date window that ends before it starts.
 *  - `isOfferLive` decides whether a stored offer is currently in its window. The
 *    read layer uses it to hide expired offers without deleting anything, so
 *    reopening one is an edit away.
 *
 * Kept framework-free so it unit-tests trivially.
 */
import { BadRequestException } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import { type PartnerOffer } from "../entities/partner.schema";

export const PARTNER_OFFER_LIMITS = {
  maxOffers: 10,
  maxLabelLength: 120,
  maxCodeLength: 64,
  maxDetailsLength: 280,
} as const;

/** Calendar day, no time and no zone. See the `PartnerOffer` doc comment. */
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

function day(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  if (!ISO_DAY.test(trimmed) || Number.isNaN(Date.parse(trimmed))) {
    throw new BadRequestException(`Date invalide : « ${trimmed} ». Format attendu : AAAA-MM-JJ.`);
  }
  return trimmed;
}

function text(value: unknown, max: number): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

export function normalizePartnerOffers(input: unknown): PartnerOffer[] {
  if (!Array.isArray(input)) return [];
  if (input.length > PARTNER_OFFER_LIMITS.maxOffers) {
    throw new BadRequestException(
      `Un partenaire peut porter au maximum ${PARTNER_OFFER_LIMITS.maxOffers} offres.`,
    );
  }
  const seen = new Set<string>();
  const out: PartnerOffer[] = [];
  for (const raw of input) {
    if (!raw || typeof raw !== "object") continue;
    const r = raw as Record<string, unknown>;

    const label = text(r.label, PARTNER_OFFER_LIMITS.maxLabelLength);
    if (!label) continue; // an offer with no label is meaningless

    const startsAt = day(r.startsAt);
    const endsAt = day(r.endsAt);
    if (startsAt && endsAt && endsAt < startsAt) {
      throw new BadRequestException(
        `L'offre « ${label} » se termine avant d'avoir commencé (${startsAt} → ${endsAt}).`,
      );
    }

    let id = typeof r.id === "string" ? r.id.trim() : "";
    if (!id || seen.has(id)) id = randomUUID();
    seen.add(id);

    const code = text(r.code, PARTNER_OFFER_LIMITS.maxCodeLength);
    const details = text(r.details, PARTNER_OFFER_LIMITS.maxDetailsLength);

    const offer: PartnerOffer = { id, label, code: code || null };
    if (details) offer.details = details;
    if (startsAt) offer.startsAt = startsAt;
    if (endsAt) offer.endsAt = endsAt;
    out.push(offer);
  }
  return out;
}

/**
 * Is this offer inside its window today? Both bounds are inclusive, and an offer
 * with neither bound runs forever. `today` is injectable so the read layer can
 * stamp one value across a whole list instead of re-deriving it per offer.
 */
export function isOfferLive(offer: PartnerOffer, today: string): boolean {
  if (offer.startsAt && offer.startsAt > today) return false;
  if (offer.endsAt && offer.endsAt < today) return false;
  return true;
}

/** Today as `YYYY-MM-DD` in Europe/Paris, the only timezone this platform serves. */
export function parisToday(now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Paris",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}
