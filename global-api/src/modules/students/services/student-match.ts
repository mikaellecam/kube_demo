import { schoolEmailDomains } from "@common/mail/school-domains";
import { normalizedFullName, normalizeName } from "@common/text/name-normalize";
import { phoneKey } from "@common/spreadsheet/phone";

/**
 * Deciding which existing student a name refers to.
 *
 * Pure functions, and deliberately NOT a service: two modules need them (the
 * cotisation import scores a spreadsheet line, the duplicates queue scores a
 * ghost against the accounts that exist), and a pure function crossing a module
 * boundary does not breach the "modules export only services" rule. Same
 * arrangement as `name-normalize`.
 *
 * The sheet holds a name, a promotion and a phone number. It does NOT hold an
 * email, and since the school addresses broke there is no longer one to derive:
 * students enrol with a personal address, which is self-chosen and unguessable.
 * So name + promotion is the only real key left, and almost every row ends up in
 * front of a human. That is the intended outcome, not a shortfall.
 *
 * Two rules govern everything here.
 *
 * A derived `prénom.nom@insa-hdf.fr` is a PROBE and never a value. It may be
 * compared against a stored address; it may never be written to
 * `students.school_email`, whose invariant is that it only holds an address
 * somebody proved they can read. A guess there lets the real owner of that
 * address fuse onto the wrong person's record on their next sign-in.
 *
 * A name is a QUESTION, never an answer. `StudentResolverService.match()` step 4
 * already refuses to attach on a name alone even when only one row comes back,
 * because homonyms exist and students can edit their own names. Nothing here may
 * regress that: only an email hit or an exact name+promotion hit auto-attaches,
 * and only when it is unambiguous.
 */

export enum MatchTier {
  /** A derived school address equals one stored on a record. */
  SCHOOL_EMAIL = "SCHOOL_EMAIL",
  /** Same normalised name AND same promotion. */
  NAME_PROMO = "NAME_PROMO",
  /** Same normalised name, different or unknown promotion. */
  NAME_ONLY = "NAME_ONLY",
  /** A near-miss on the name with the same promotion. Hand-filled sheets slip. */
  NAME_FUZZY = "NAME_FUZZY",
}

/** The tiers strong enough to attach without a human, when unambiguous. */
const AUTO_TIERS: readonly MatchTier[] = [MatchTier.SCHOOL_EMAIL, MatchTier.NAME_PROMO];

const TIER_RANK: Record<MatchTier, number> = {
  [MatchTier.SCHOOL_EMAIL]: 0,
  [MatchTier.NAME_PROMO]: 1,
  [MatchTier.NAME_ONLY]: 2,
  [MatchTier.NAME_FUZZY]: 3,
};

/** How far apart two names may be and still be offered as the same person. */
const MAX_NAME_DISTANCE = 2;

/** One student, as the matcher needs them. Loaded once for the whole file. */
export interface MatchableStudent {
  id: string;
  firstName: string;
  lastName: string;
  normalizedFullName: string;
  promotion: string | null;
  schoolEmail: string | null;
  personalEmail: string | null;
  phone: string | null;
  /** Whether a login is attached. A ghost has none. */
  isClaimed: boolean;
  createdAt: Date | string;
}

export interface MatchInput {
  firstName: string;
  lastName: string;
  promotion: string | null;
  phone: string | null;
}

export interface MatchCandidate {
  studentId: string;
  tier: MatchTier;
  /**
   * Whether the sheet's phone matches the one on the record. Never a tier of its
   * own: the phone is optional on an account, so the column is nearly empty and
   * an absence means nothing. When it IS present it is worth a great deal, so it
   * ranks candidates and is shown to the reviewer.
   */
  phoneMatches: boolean;
  /**
   * Both sides carry a number and they differ. Unlike an absence, this is
   * evidence, against: it ranks the candidate last within its tier and warns the
   * reviewer. Still never a veto, because people change numbers.
   */
  phoneDiffers: boolean;
  firstName: string;
  lastName: string;
  promotion: string | null;
  schoolEmail: string | null;
  personalEmail: string | null;
  isClaimed: boolean;
  createdAt: Date | string;
}

/**
 * Every plausible spelling of `prénom.nom@domaine`.
 *
 * Compound names have no single canonical form: "Jean-Baptiste Le Gall" is
 * plausibly `jean-baptiste.le-gall` or `jeanbaptiste.legall`, and the school
 * has never told us which. Probing all of them costs nothing.
 */
export function derivedSchoolEmails(firstName: string, lastName: string): string[] {
  const variants = (part: string): string[] => {
    const base = normalizeName(part);
    if (!base) return [];
    return [...new Set([base.replace(/\s+/g, "-"), base.replace(/[\s-]+/g, "")])].filter(Boolean);
  };

  const firsts = variants(firstName);
  const lasts = variants(lastName);
  if (!firsts.length || !lasts.length) return [];

  const out = new Set<string>();
  for (const domain of schoolEmailDomains()) {
    for (const f of firsts) {
      for (const l of lasts) out.add(`${f}.${l}@${domain}`);
    }
  }
  return [...out];
}

/**
 * Levenshtein distance, abandoned as soon as it exceeds `max`.
 *
 * In memory rather than `pg_trgm`, because this codebase deliberately keeps
 * Postgres extensions out of the matching path (the same reason
 * `normalized_full_name` is stored rather than computed with `unaccent`).
 */
export function nameDistance(a: string, b: string, max = MAX_NAME_DISTANCE): number {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > max) return max + 1;

  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      row[j] = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + cost);
      if (row[j] < best) best = row[j];
    }
    // Every remaining path runs through this row, so it can only get worse.
    if (best > max) return max + 1;
    prev = row;
  }
  return prev[b.length];
}

/**
 * Rank the students who could be this line, best first.
 *
 * Runs against the whole student table held in memory. The alternative, one
 * typeahead query per row, is 300 round trips for a 300-line file and still
 * misses candidates, because that endpoint caps at 8 results and refuses queries
 * under four characters.
 */
export function scoreCandidates(
  input: MatchInput,
  students: readonly MatchableStudent[],
): MatchCandidate[] {
  const normName = normalizedFullName(input.firstName, input.lastName);
  const derived = new Set(derivedSchoolEmails(input.firstName, input.lastName));
  const sheetPhone = phoneKey(input.phone);

  const candidates: MatchCandidate[] = [];
  for (const student of students) {
    const tier = tierFor(input, student, normName, derived);
    if (!tier) continue;
    const studentPhone = phoneKey(student.phone);
    const bothPhones = sheetPhone !== null && studentPhone !== null;
    candidates.push({
      studentId: student.id,
      tier,
      phoneMatches: bothPhones && sheetPhone === studentPhone,
      phoneDiffers: bothPhones && sheetPhone !== studentPhone,
      firstName: student.firstName,
      lastName: student.lastName,
      promotion: student.promotion,
      schoolEmail: student.schoolEmail,
      personalEmail: student.personalEmail,
      isClaimed: student.isClaimed,
      createdAt: student.createdAt,
    });
  }

  return candidates.sort(
    (a, b) =>
      TIER_RANK[a.tier] - TIER_RANK[b.tier] ||
      Number(b.phoneMatches) - Number(a.phoneMatches) ||
      Number(a.phoneDiffers) - Number(b.phoneDiffers) ||
      // A claimed record before a ghost: attaching to the person who can
      // actually see the cotisation is the more useful default to offer.
      Number(b.isClaimed) - Number(a.isClaimed) ||
      a.lastName.localeCompare(b.lastName),
  );
}

function tierFor(
  input: MatchInput,
  student: MatchableStudent,
  normName: string,
  derived: ReadonlySet<string>,
): MatchTier | null {
  if (student.schoolEmail && derived.has(student.schoolEmail.toLowerCase())) {
    return MatchTier.SCHOOL_EMAIL;
  }
  if (student.normalizedFullName === normName) {
    const samePromo =
      input.promotion !== null &&
      student.promotion !== null &&
      input.promotion === student.promotion;
    return samePromo ? MatchTier.NAME_PROMO : MatchTier.NAME_ONLY;
  }
  // Fuzzy only ever inside the same promotion. Across promotions it produces
  // strangers who happen to be spelled alike, which is noise a reviewer has to
  // read past on every row.
  if (
    input.promotion !== null &&
    student.promotion !== null &&
    input.promotion === student.promotion &&
    nameDistance(student.normalizedFullName, normName) <= MAX_NAME_DISTANCE
  ) {
    return MatchTier.NAME_FUZZY;
  }
  return null;
}

export type AutoDecision =
  | { decision: "ATTACH"; studentId: string; tier: MatchTier }
  | { decision: "PENDING" };

/**
 * Whether this row can skip the human.
 *
 * Only the best tier present is considered, and only if it is an auto tier and
 * exactly one candidate holds it. Two people at the same strength is precisely
 * the case a human has to look at, and a weaker tier below a stronger one is not
 * evidence against it.
 */
export function autoDecision(candidates: readonly MatchCandidate[]): AutoDecision {
  const best = candidates[0];
  if (!best || !AUTO_TIERS.includes(best.tier)) return { decision: "PENDING" };
  const sameTier = candidates.filter((c) => c.tier === best.tier);
  if (sameTier.length !== 1) return { decision: "PENDING" };
  return { decision: "ATTACH", studentId: best.studentId, tier: best.tier };
}
