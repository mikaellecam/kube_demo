/**
 * French phone numbers, as they survive a trip through Excel.
 *
 * The rentrée cotisation sheet reads `783771577`: nine digits, because the cell
 * was typed as a NUMBER and Excel dropped the leading zero. `cell()` stringifies
 * that faithfully, so without a repair here every imported number is unusable
 * for contacting anybody.
 *
 * The same repair is what makes the two sides of a comparison comparable at all.
 * A student typing their own number into the app types `06 12 34 56 78`; the
 * sheet holds `612345678`. Those are the same number and no string comparison
 * says so. So every comparison goes through `phoneKey`, never through the raw
 * value, on BOTH sides.
 */

/**
 * A number somebody typed into a form, as opposed to one read out of a sheet.
 *
 * `phoneKey` is deliberately forgiving because an import must salvage whatever
 * the cell held; a field a human just filled in can be strict instead, and catch
 * the typo while they are still looking at it. Accepts `0X XX XX XX XX` with
 * spaces, dots or dashes, and the `+33` / `0033` spellings.
 *
 * ponytail: French numbering only. If an A&C ever lists a foreign number, widen
 * this rather than loosening it back to "any string".
 */
export const FRENCH_PHONE_RE = /^(?:(?:\+|00)33\s?|0)\s?[1-9](?:[\s.-]?\d{2}){4}$/;

/**
 * A student's own number, French or not: an optional `+`, then 9 to 15 digits
 * (the E.164 ceiling) with spaces, dots or dashes between them.
 *
 * Looser than `FRENCH_PHONE_RE` on purpose. It gates the mandatory onboarding,
 * so an international student refused here could not use the app at all. Nine
 * digits is also `phoneKey`'s floor, so every number it accepts can still be
 * matched against a cotisation sheet.
 */
export const TYPED_PHONE_RE = /^\+?(?:[\s.-]*\d){9,15}[\s.-]*$/;

/** Digits only, plus a leading `+` if the caller wrote one. */
function digits(raw: string): string {
  return raw.replace(/[^\d]/g, "");
}

/**
 * The comparison key: the last 9 digits, which is the part that identifies the
 * line in France whatever prefix it was written with.
 *
 *   `0612345678`     → `612345678`
 *   `+33 6 12 34 56 78` → `612345678`
 *   `612345678`      → `612345678`
 *
 * Null below 9 digits. A partial number must never match, and a 4-digit cell is
 * a typo rather than a phone.
 */
export function phoneKey(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const d = digits(raw);
  if (d.length < 9) return null;
  return d.slice(-9);
}

/**
 * The storage form: `0XXXXXXXXX`, rebuilt from the key.
 *
 * Returns null rather than a guess when there is no 9-digit line in there, so a
 * junk cell lands as NULL instead of as a plausible-looking wrong number.
 */
export function normalizePhone(raw: string | null | undefined): string | null {
  const key = phoneKey(raw);
  return key ? `0${key}` : null;
}

/** Whether two numbers are the same line, ignoring how either was written. */
export function samePhone(a: string | null | undefined, b: string | null | undefined): boolean {
  const ka = phoneKey(a);
  const kb = phoneKey(b);
  return ka !== null && ka === kb;
}
