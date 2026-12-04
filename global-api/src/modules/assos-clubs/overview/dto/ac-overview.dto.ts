/**
 * Cross-org overview of the associations & clubs, for the BDE's pôle A&C.
 *
 * PII-FREE BY CONSTRUCTION. This is a READ-level endpoint that returns every
 * club at once, so it carries counts and never people: no student names, no
 * school emails, no promotions, no member lists. `grant-coverage.spec.ts` pins
 * that. If you need to see who is in a roster, that is the per-org detail page,
 * which is a deliberate second click.
 */

/** Whether a fiche section is visible in the app and/or waiting on the BDE. */
export interface AcFicheSectionDto {
  /** An APPROVED submission exists, so students can see it. */
  live: boolean;
  /** An open submission: DRAFT is the club's business, PENDING is the BDE's. */
  open: "DRAFT" | "PENDING" | null;
}

/** "Is this club set up?" Five booleans and their score. */
export interface AcHealthDto {
  /**
   * Legacy shared A&C logins still bound to the org. No longer scored: people
   * act for their org with their own login now (`accessCount`). Kept so a
   * dashboard deployed before this API does not break.
   */
  serviceAccountCount: number;
  /** People who can act for the org on the dashboard (modules/ac-access). */
  accessCount: number;
  fiche: { card: AcFicheSectionDto; detail: AcFicheSectionDto };
  categories: { id: string; slug: string; name: string }[];
  hasPin: boolean;
  memberCount: number;
  /** How many of the five setup steps are done: access, fiche, themes, pin, roster. */
  score: number;
}

/** "Is this club alive this year?" */
export interface AcActivityDto {
  events: { total: number; upcoming: number; lastAt: string | null };
  posts: { published: number; lastAt: string | null };
  subscribers: number;
  /** Most recent of the event and post timestamps: the club's last sign of life. */
  lastSignOfLife: string | null;
}

/**
 * "What is this club doing with the BDE's money?"
 *
 * `spent` and `remaining` are null for an ASSOCIATION: it banks its own money,
 * so the BDE ledger says nothing true about what it spent. Only the
 * subvention the BDE granted is meaningful. Reporting 0 there would read as
 * "spent nothing" instead of "we cannot know".
 */
export interface AcMoneyDto {
  subvention: {
    allocated: string;
    spent: string | null;
    remaining: string | null;
  };
  expenseReports: { pending: number; approvedTotal: string };
}

/** "What does the pôle owe an answer on?" The queue view's sort key. */
export interface AcTodoDto {
  fiches: number;
  events: number;
  posts: number;
  treasuryRequests: number;
  expenseReports: number;
  total: number;
}

export interface AcOverviewRowDto {
  org: {
    id: string;
    name: string;
    slug: string;
    type: "CLUB" | "ASSOCIATION";
    status: "ACTIVE" | "ARCHIVED";
    contactEmail: string | null;
  };
  logoUrl: string | null;
  health: AcHealthDto;
  activity: AcActivityDto;
  money: AcMoneyDto;
  todo: AcTodoDto;
}

export interface AcOverviewTotalsDto {
  orgs: number;
  clubs: number;
  associations: number;
  /** Legacy, see `serviceAccountCount`. */
  withoutServiceAccount: number;
  /** Orgs where nobody can act on the dashboard yet: send them their link. */
  withoutAccess: number;
  withoutLiveFiche: number;
  withoutMembers: number;
  subventionAllocated: string;
  subventionRemaining: string;
  todo: number;
  /** Mean health score across the orgs, 0 to 5, one decimal. */
  averageHealth: string;
}

export interface AcOverviewDto {
  /**
   * The A&C year on the calendar, for the header. NOT the year every count is
   * taken in: each row counts its org's own recorded term, which differs from
   * this between a May handover and the August turnover.
   */
  mandateYear: string;
  /** BDE mandate (Feb to Feb) the money covers. */
  bdeMandateYear: string;
  window: { from: string; to: string };
  rows: AcOverviewRowDto[];
  totals: AcOverviewTotalsDto;
}
