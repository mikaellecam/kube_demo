/**
 * The single rule deciding whether an A&C organization may WRITE, as opposed to
 * merely reading. The charter counterpart of `canStudentInteract`: pure, `now`
 * injected, every input a stored fact.
 *
 * Clubs and associations are both subject to it, under one identical rule: same
 * validity, same grace window, same onboarding runway, same triggers. What
 * differs is only WHICH blank document they sign, and that is carried by
 * `ac_charter_templates.org_type`, resolved before this function is called. The
 * UMBRELLA row is the BDE itself and is never gated.
 *
 * A type with no template in force is NOT_APPLICABLE, which is what lets the two
 * campaigns start independently: publishing the association charter cannot block
 * a single club, and vice versa.
 *
 * NOTHING HERE IS CACHED OR DENORMALISED. The status is recomputed from
 * `ac_charters` + `ac_charter_templates` + `ac_mandates` + `ac_charter_extensions`
 * on every read, so the write-block guard, the association's own banner, the BDE
 * compliance board and the reminder sweep cannot give different answers to the
 * same question. A stored `charter_status` column would be a second source of
 * truth that drifts from the dates deciding it, with nothing at runtime saying so.
 *
 * DATES, NOT INSTANTS. Every deadline is an ISO `YYYY-MM-DD` day, compared as a
 * string (which is exactly correct for that format) rather than through Date
 * arithmetic. `valid_until`, `resign_by` and `extended_until` are DATE columns
 * because every French administrative deadline is a day: with a timestamp, an
 * association validated at 14:32 would watch its access disappear mid-afternoon
 * of a day it still believed it had. `now` is resolved to a day in
 * `Europe/Paris`, not UTC, so a container running UTC does not shift the
 * boundary for the people the rule applies to.
 */

/** An ISO calendar day, `YYYY-MM-DD`. Comparable with `<` and `>`. */
export type IsoDate = string;

/**
 * The three clocks, as the BDE set them (`app_settings.charter_*_days`).
 *
 * Every one of them is optional and OFF by default. A charter regime is a
 * decision, not a constant: until the BDE says how long a signature lasts, a
 * signed charter does not expire, and until it says how long the tolerance is,
 * nothing is ever blocked. What stays hardcoded is only what is not a limit:
 * the renewal window, which is a UI horizon and a carry-over cap.
 *
 * Passed in on the facts rather than read here, so the rule stays a pure
 * function of stored facts and the guard, the banner, the board and the sweep
 * all decide against the same numbers.
 */
export interface CharterLimits {
  /** How long a validated charter lasts. Null: it does not expire on its own. */
  validityDays: number | null;
  /** Days between the deadline and writes stopping. Null: writes never stop. */
  graceDays: number | null;
  /** The runway an org that has never signed gets. Null: no clock on it. */
  onboardingDays: number | null;
}

/** No clock runs. The state every organization is in until the BDE sets one. */
export const NO_CHARTER_LIMITS: CharterLimits = {
  validityDays: null,
  graceDays: null,
  onboardingDays: null,
};

/**
 * How early a renewal still carries its unused days over, and how early the
 * "expire bientôt" warning starts. One number for both on purpose: the warning
 * should appear exactly when renewing early stops costing the association
 * anything.
 */
export const CHARTER_RENEWAL_WINDOW_DAYS = 60;

/** Why the current deadline is the date it is. Drives the copy shown to the org. */
export type CharterDeadlineReason =
  /** The ordinary expiry of a validated charter, under the validity in force. */
  | "NATURAL"
  /** The BDE published a new template version carrying a re-sign date. */
  | "TEMPLATE_UPDATED"
  /** A passation was recorded, so the sitting president must sign. */
  | "PASSATION"
  /** Never signed: the runway granted when the template was published. */
  | "ONBOARDING";

export type CharterState =
  /** Not an association, or the BDE has published no charter to sign. */
  | "NOT_APPLICABLE"
  /** Required, never validated, still inside the onboarding runway. */
  | "MISSING"
  /** A submission is waiting on the BDE. Suspends the block, see below. */
  | "PENDING"
  | "VALID"
  /** Inside the renewal window. Warnings only. */
  | "EXPIRING_SOON"
  /** Past the deadline, inside the grace window. Warnings only. */
  | "GRACE"
  /** Past grace. Reads still work everywhere; writes do not. */
  | "BLOCKED";

/** Everything the rule reads. One row's worth, straight off the status query. */
export interface CharterFacts {
  orgType: "UMBRELLA" | "CLUB" | "ASSOCIATION";
  orgCreatedAt: Date | string;
  /**
   * The template in force FOR THIS ORGANIZATION'S TYPE, or null while the BDE
   * has published none for it. Resolved by the facts query, which joins on
   * `org_type`, so a club never sees the association template.
   */
  template: {
    id: string;
    publishedAt: Date | string;
    resignBy: IsoDate | null;
  } | null;
  /** The org's live charter, or null if it has never had one validated. */
  activeCharter: {
    templateId: string;
    /**
     * Which series that signature belongs to. Carried because an organization's
     * type can CHANGE: a club that formalises into an association keeps its
     * ACTIVE club charter, and without this the rule would read that signature
     * as covering the association charter it has never seen.
     */
    templateOrgType: "UMBRELLA" | "CLUB" | "ASSOCIATION" | null;
    validUntil: IsoDate | null;
    validatedAt: Date | string | null;
  } | null;
  /**
   * `min(ac_access.created_at)`: when the first person could act for this org on
   * the dashboard, or null while nobody can. Revoked rows count, because the
   * question is whether the org was ever handed the keys, not whether it still
   * holds them.
   */
  firstAccessAt: Date | string | null;
  /** A charter uploaded and awaiting a BDE decision. */
  hasPendingSubmission: boolean;
  /** `max(ac_mandates.passation_recorded_at)`, the moment we were TOLD. */
  latestPassationRecordedAt: Date | string | null;
  /** `max(ac_charter_extensions.extended_until)` among live rows. */
  extensionUntil: IsoDate | null;
  /** The clocks in force, from the settings singleton. */
  limits: CharterLimits;
}

export interface CharterStatus {
  state: CharterState;
  /** True once a template is in force for the organization's type. */
  requiresCharter: boolean;
  /** Last day the charter is valid. */
  expiresOn: IsoDate | null;
  /** First day on which writes stop. */
  blocksOn: IsoDate | null;
  /** Negative once expired. Null when no deadline applies. */
  daysUntilExpiry: number | null;
  reason: CharterDeadlineReason | null;
  writeBlocked: boolean;
}

/**
 * The org's live charter, but only if it was signed against ITS OWN series.
 *
 * An organization's type is editable, and a charter signed as a club says
 * nothing about the association charter. Reading one across the split is wrong
 * in both directions: it would credit an org for a document it never signed,
 * and, once the other series carries an elapsed `resign_by`, trigger 1 would
 * compare two templates that were never alternatives and block the org the
 * instant the BDE saved the type change, with a deadline already in the past.
 *
 * Returning null instead puts the org in the never-signed branch, which is the
 * honest description: it has not signed this charter, and it gets the same
 * onboarding runway as any organization meeting it for the first time.
 */
export function activeCharterInSeries(facts: CharterFacts): CharterFacts["activeCharter"] {
  const active = facts.activeCharter;
  if (!active) return null;
  // Null means the signed template row could not be read, which is a data
  // repair rather than a cross-series signature; treat it as its own series so a
  // missing join never invents a deadline.
  if (active.templateOrgType && active.templateOrgType !== facts.orgType) return null;
  return active;
}

const MS_PER_DAY = 86_400_000;

const PARIS_DAY = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/Paris",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/** The calendar day an instant falls on, in the timezone the users live in. */
export function toIsoDate(value: Date | string): IsoDate {
  // Already a bare ISO day (a DATE column comes back as one). Trust it, and in
  // particular do NOT round-trip it through Date, which would reinterpret it as
  // UTC midnight and can shift it a day.
  if (typeof value === "string") {
    if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
    value = new Date(value);
  }
  const parts = PARIS_DAY.formatToParts(value);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

/** Calendar-day arithmetic through UTC, so no DST transition can eat a day. */
export function addDays(day: IsoDate, days: number): IsoDate {
  const [y, m, d] = day.split("-").map(Number);
  const shifted = new Date(Date.UTC(y, m - 1, d) + days * MS_PER_DAY);
  return shifted.toISOString().slice(0, 10);
}

/** Whole days from `from` to `to`. Negative when `to` is in the past. */
export function daysBetween(from: IsoDate, to: IsoDate): number {
  const at = (day: IsoDate) => {
    const [y, m, d] = day.split("-").map(Number);
    return Date.UTC(y, m - 1, d);
  };
  return Math.round((at(to) - at(from)) / MS_PER_DAY);
}

const minDay = (a: IsoDate, b: IsoDate): IsoDate => (a < b ? a : b);
const maxDay = (a: IsoDate, b: IsoDate): IsoDate => (a > b ? a : b);

/**
 * When a charter validated today should next expire.
 *
 * A CAP, not an extension: an association renewing inside the window carries its
 * unused days over, up to `CHARTER_RENEWAL_WINDOW_DAYS` of them, so renewing on
 * time is never punished and renewing very early is never rewarded with a
 * compounding bonus. Renewing at T-90 yields `previous + 335`, so a habitually
 * early association's anniversary drifts slightly earlier each cycle and never
 * later. Say "au maximum 60 jours reportés" wherever this is surfaced, or the
 * first association to renew three months early will file it as a bug.
 *
 * `forced` covers a re-signature the BDE demanded (a new template version, or a
 * passation). There the cap is lifted and the new term runs from the previous
 * expiry, because the association should not pay days for a decision it did not
 * make.
 */
export function nextValidUntil(
  previousValidUntil: IsoDate | null,
  today: IsoDate,
  validityDays: number | null,
  forced = false,
): IsoDate | null {
  // No validity in force: the charter is stamped with no expiry at all. The
  // column stays NULL rather than carrying a date nothing would honour, so
  // turning the clock back on later cannot resurrect a deadline computed under
  // a regime that was not running.
  if (validityDays === null) return null;
  // Handled as its own branch rather than by comparing a null: a first-ever
  // charter has no previous term to carry anything over from.
  if (previousValidUntil === null) return addDays(today, validityDays);
  // Already lapsed. Nothing left to carry over, so the clock restarts now.
  if (previousValidUntil <= today) return addDays(today, validityDays);
  if (forced) return addDays(previousValidUntil, validityDays);
  const anchor = minDay(previousValidUntil, addDays(today, CHARTER_RENEWAL_WINDOW_DAYS));
  return addDays(anchor, validityDays);
}

interface Deadline {
  on: IsoDate;
  reason: CharterDeadlineReason;
}

/** No deadline applies: required, not late, and nothing to be late for. */
const openEnded = (facts: CharterFacts): CharterStatus => ({
  state: facts.activeCharter ? "VALID" : "MISSING",
  requiresCharter: true,
  expiresOn: null,
  blocksOn: null,
  daysUntilExpiry: null,
  reason: null,
  writeBlocked: false,
});

const NOT_APPLICABLE: CharterStatus = {
  state: "NOT_APPLICABLE",
  requiresCharter: false,
  expiresOn: null,
  blocksOn: null,
  daysUntilExpiry: null,
  reason: null,
  writeBlocked: false,
};

/**
 * The whole rule, in one pure function.
 *
 * The deadline is the MINIMUM over every active trigger, never the most recently
 * written one. That is not a detail: an association correctly blocked for expiry
 * on 2026-12-31 that then records a passation on 2027-01-10 would, under a
 * last-writer-wins recompute, have its deadline moved to 2027-02-09 and be
 * silently UNBLOCKED by the very act of admitting it changed president.
 */
export function computeCharterStatus(
  facts: CharterFacts | null | undefined,
  now: Date = new Date(),
): CharterStatus {
  if (!facts) return NOT_APPLICABLE;
  // The BDE's own umbrella row signs nothing. Clubs and associations are both
  // in, and are told apart only by which template the facts query found for them.
  if (facts.orgType === "UMBRELLA") return NOT_APPLICABLE;
  // No blank charter in force FOR THIS TYPE means there is nothing to sign, so
  // nothing to be late with. This is what lets the feature ship with no backfill
  // and no flag-day, and what lets the club campaign start months after the
  // association one: the block is structurally incapable of firing until the BDE
  // publishes a template for that type, and the BDE can see who is out of
  // compliance before that ever happens.
  if (!facts.template) return NOT_APPLICABLE;

  // Normalised ONCE, here, so the deadline, the state and the reminder copy all
  // see the same charter. Scoping it inside resolveDeadline alone would leave
  // resolveState calling a cross-series signature "EXPIRING_SOON" against a
  // deadline computed as if the org had never signed.
  const scoped: CharterFacts = { ...facts, activeCharter: activeCharterInSeries(facts) };

  const today = toIsoDate(now);
  const deadline = resolveDeadline(scoped, today);
  // Every clock off, or none of them reached this org: it owes a charter and
  // owes it by no date. Reads and writes both continue.
  if (!deadline) return openEnded(scoped);

  const grace = facts.limits.graceDays;
  // No tolerance configured means no block, not a block on the deadline itself.
  // `blocksOn` is what the guard, the banner and the board all read, so a null
  // here turns the write block off everywhere at once, which is the point.
  const naturalBlock = grace === null ? null : addDays(deadline.on, grace);
  const blocksOn =
    naturalBlock && facts.extensionUntil
      ? maxDay(naturalBlock, facts.extensionUntil)
      : naturalBlock;

  const daysUntilExpiry = daysBetween(today, deadline.on);

  // A submission filed before the block lands suspends it while the BDE decides.
  // An association that did its part on time must not lose write access because
  // the queue was slow; on rejection the block simply resumes, and the BDE can
  // extend if it wants to be kinder than that.
  const blocked = blocksOn !== null && today >= blocksOn && !facts.hasPendingSubmission;

  return {
    state: resolveState(scoped, today, deadline, blocksOn, blocked),
    requiresCharter: true,
    expiresOn: deadline.on,
    blocksOn,
    daysUntilExpiry,
    reason: deadline.reason,
    writeBlocked: blocked,
  };
}

function resolveDeadline(facts: CharterFacts, today: IsoDate): Deadline | null {
  const template = facts.template!;
  const active = facts.activeCharter;
  const { validityDays, onboardingDays } = facts.limits;

  if (!active) {
    // No runway configured: the org is asked for its charter, on no clock. A
    // re-sign date the BDE typed by hand still counts, since that is an explicit
    // deadline rather than one of the clocks being switched off here.
    if (onboardingDays === null) {
      return template.resignBy ? { on: template.resignBy, reason: "TEMPLATE_UPDATED" } : null;
    }
    // Never signed, and nobody has ever been able to act for the org: it cannot
    // download the charter, cannot upload one back, and has not been asked for
    // anything. Its runway has not started, so the deadline sits a full
    // onboarding window out and slides with today until access exists. That is
    // what keeps the reminder sweep off it (a deadline 60 days out is never due)
    // and makes the write block unreachable, which matters because the block
    // would otherwise be waiting for the first person the day they finally log
    // in. `resignBy` is skipped for the same reason: an org that cannot act
    // cannot re-sign either.
    if (!facts.firstAccessAt) {
      return { on: addDays(today, onboardingDays), reason: "ONBOARDING" };
    }
    // The runway starts at whichever came LAST: the template being published,
    // and the `max` is not cosmetic. Measured from `created_at` alone, every org
    // that existed before the first template was published would be past its
    // window the instant the BDE publishes, blocked without ever being asked.
    // the org being created, or the org getting its first dashboard access. So a
    // brand new association gets its own full window rather than inheriting an
    // old campaign's, and an association invited months after the campaign
    // started gets one too.
    const runwayFrom = maxDay(
      maxDay(toIsoDate(template.publishedAt), toIsoDate(facts.orgCreatedAt)),
      toIsoDate(facts.firstAccessAt),
    );
    const onboarding = addDays(runwayFrom, onboardingDays);
    if (template.resignBy && template.resignBy < onboarding) {
      return { on: template.resignBy, reason: "TEMPLATE_UPDATED" };
    }
    return { on: onboarding, reason: "ONBOARDING" };
  }

  const candidates: Deadline[] = [];

  // Gated on the clock being in force, not just on the column: a charter
  // stamped while a validity was configured must stop expiring when the BDE
  // turns the validity off, or the setting would only apply to future
  // signatures and the orgs it was changed for would keep their old deadline.
  if (validityDays !== null) {
    if (active.validUntil) {
      candidates.push({ on: active.validUntil, reason: "NATURAL" });
    } else if (active.validatedAt) {
      // Signed while no validity was running, so nothing was stamped. Counting
      // the new term from the SIGNATURE is the only honest reading: falling
      // through to the repair branch below would declare every charter signed
      // during the open-ended period expired on the day the BDE first sets a
      // validity, and block the lot of them one grace window later.
      candidates.push({
        on: addDays(toIsoDate(active.validatedAt), validityDays),
        reason: "NATURAL",
      });
    }
  }

  // Trigger 1. Only bites when the live signature is against an older template
  // AND the BDE attached a re-sign date to the new one; without a date, orgs
  // pick the new version up at their own natural expiry.
  if (active.templateId !== template.id && template.resignBy) {
    candidates.push({ on: template.resignBy, reason: "TEMPLATE_UPDATED" });
  }

  // Trigger 2. Deliberately gated on an ACTIVE charter existing: in the
  // never-signed branch above, every passation the org ever recorded would
  // qualify, so an association that recorded its September handover would be
  // past its block date the moment the BDE published the first template. That is
  // precisely the rentree sequence.
  //
  // Anchored on when we were TOLD, never on the passation date itself, so a
  // handover entered months late still buys the full grace window.
  if (facts.latestPassationRecordedAt) {
    const recorded = toIsoDate(facts.latestPassationRecordedAt);
    const validated = active.validatedAt ? toIsoDate(active.validatedAt) : null;
    if (!validated || recorded > validated) {
      candidates.push({ on: recorded, reason: "PASSATION" });
    }
  }

  if (candidates.length === 0) {
    // Reached only when a validity is in force and the live charter carries
    // neither a `valid_until` nor a `validated_at`, which is a data repair:
    // treating that gap as "expired today" rather than "valid forever" keeps it
    // from silently granting an indefinite pass. With no validity in force, the
    // missing `valid_until` is the ordinary case and means exactly what it says.
    if (validityDays === null) return null;
    return { on: today, reason: "NATURAL" };
  }

  return candidates.reduce((a, b) => (b.on < a.on ? b : a));
}

function resolveState(
  facts: CharterFacts,
  today: IsoDate,
  deadline: Deadline,
  blocksOn: IsoDate | null,
  blocked: boolean,
): CharterState {
  if (blocked) return "BLOCKED";
  if (facts.hasPendingSubmission) return "PENDING";
  if (blocksOn !== null && today >= blocksOn) return "GRACE";
  if (today > deadline.on) return "GRACE";
  if (!facts.activeCharter) return "MISSING";
  if (daysBetween(today, deadline.on) <= CHARTER_RENEWAL_WINDOW_DAYS) return "EXPIRING_SOON";
  return "VALID";
}
