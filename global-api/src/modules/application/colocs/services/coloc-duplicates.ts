import { normalizeName } from "@common/text/name-normalize";

/** Two colocs this close are at the same address (geocoded points can differ by a few metres). */
export const SAME_ADDRESS_METRES = 50;
/** Dice score on character pairs, after the generic words are dropped. */
export const SIMILAR_NAME_SCORE = 0.5;

/** Words every coloc name shares, which would make "La Coloc X" look like "La Coloc Y". */
const GENERIC_WORDS = new Set([
  "coloc",
  "colocs",
  "colocation",
  "la",
  "le",
  "les",
  "l",
  "de",
  "du",
  "des",
  "d",
  "the",
]);

export interface DuplicateSubject {
  /** Coloc or revision id, depending on `kind`. */
  id: string;
  kind: "COLOC" | "REQUEST";
  name: string;
  addressLabel: string;
  lat: number;
  lng: number;
}

export interface DuplicateCandidate extends DuplicateSubject {
  distanceMetres: number;
  nameScore: number;
  reasons: ("ADDRESS" | "NAME")[];
}

export function distanceMetres(a: { lat: number; lng: number }, b: { lat: number; lng: number }) {
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLng = (b.lng - a.lng) * rad;
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * 6_371_000 * Math.asin(Math.sqrt(h));
}

function significant(name: string): string {
  return normalizeName(name)
    .replace(/[^a-z0-9 ]/g, " ")
    .split(" ")
    .filter((w) => w && !GENERIC_WORDS.has(w))
    .join(" ");
}

function pairs(s: string): string[] {
  const out: string[] = [];
  for (let i = 0; i < s.length - 1; i++) out.push(s.slice(i, i + 2));
  return out;
}

/** 0..1, Sørensen-Dice over character pairs of the significant words. */
export function nameSimilarity(a: string, b: string): number {
  const x = significant(a);
  const y = significant(b);
  if (!x || !y) return x === y ? 1 : 0;
  if (x === y) return 1;
  const left = pairs(x);
  const right = pairs(y);
  if (left.length === 0 || right.length === 0) return 0;
  const pool = new Map<string, number>();
  for (const p of right) pool.set(p, (pool.get(p) ?? 0) + 1);
  let shared = 0;
  for (const p of left) {
    const n = pool.get(p) ?? 0;
    if (n > 0) {
      shared++;
      pool.set(p, n - 1);
    }
  }
  return (2 * shared) / (left.length + right.length);
}

/**
 * What a reviewer should look at before approving `target`: anything at the
 * same address or with a similar name, closest first. Deliberately generous,
 * since the human decides; a missed duplicate is worse than an extra row.
 */
export function findDuplicateCandidates(
  target: { name: string; lat: number; lng: number },
  pool: DuplicateSubject[],
): DuplicateCandidate[] {
  return pool
    .map((s) => {
      const distance = distanceMetres(target, s);
      const score = nameSimilarity(target.name, s.name);
      const reasons: DuplicateCandidate["reasons"] = [];
      if (distance <= SAME_ADDRESS_METRES) reasons.push("ADDRESS");
      if (score >= SIMILAR_NAME_SCORE) reasons.push("NAME");
      return { ...s, distanceMetres: Math.round(distance), nameScore: score, reasons };
    })
    .filter((c) => c.reasons.length > 0)
    .sort((a, b) => a.distanceMetres - b.distanceMetres);
}
