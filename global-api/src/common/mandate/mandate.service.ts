import { BadRequestException, Injectable } from "@nestjs/common";

const MANDATE_RE = /^(\d{4})-(\d{4})$/;

const pad = (n: number): string => String(n).padStart(2, "0");

export type OrgMandateType = "UMBRELLA" | "CLUB" | "ASSOCIATION";

/**
 * Single source of truth for the two BDI mandate calendars.
 *
 * Although the BDE election happens around February 12 and the A&C teams
 * change around mid-May, the OPERATIONAL handover of treasury data only
 * happens at the start of the next academic year (August). The outgoing
 * BDI/A&C team keeps closing books, reimbursing late NDFs, generating the
 * mandate report PDF, etc. for several months after the election. Rotating
 * the platform's "current mandate" at August matches how the team actually
 * works and avoids surprising defaults in the early-summer window.
 *
 * A mandate year is stored as "YYYY-YYYY" everywhere in the schema. The org
 * type tells callers which calendar applies; mandate strings between calendars
 * happen to align by string in normal operation (cotisation paid in mandate
 * 2025-2026 covers A&C mandate 2025-2026 by default).
 */
@Injectable()
export class MandateService {
  private static readonly CUTOVER_MONTH_INDEX = 7; // August

  currentBdeMandate(now: Date = new Date()): string {
    return this.computeMandate(now, MandateService.CUTOVER_MONTH_INDEX);
  }

  currentAcMandate(now: Date = new Date()): string {
    return this.computeMandate(now, MandateService.CUTOVER_MONTH_INDEX);
  }

  currentForOrg(orgType: OrgMandateType, now: Date = new Date()): string {
    return orgType === "UMBRELLA" ? this.currentBdeMandate(now) : this.currentAcMandate(now);
  }

  /**
   * The mandate year whose WINDOW contains `now`, which is deliberately NOT
   * what `currentBdeMandate` answers.
   *
   * The two disagree between 15 February and 1 August every year, and both are
   * right for their own question. "Whose mandate is being administered?" is the
   * cutover answer: the outgoing team is still closing its books in March, so
   * the label stays put until August. "Which period does today's money belong
   * to?" is this one: a transaction entered in March falls in the window that
   * opened on 15 February, and reporting it under the window that closed on the
   * 14th would leave it in no period at all.
   *
   * Derived by testing candidate years against the window functions rather than
   * repeating 02-15 / 09-01 here, so moving a boundary moves both at once.
   */
  mandateYearOn(now: Date = new Date()): string {
    return this.yearContaining(now, (year) => this.mandateWindow(year));
  }

  /** As `mandateYearOn`, on an association's exercice calendar (1 Sept → 31 Aug). */
  exerciceYearOn(now: Date = new Date()): string {
    return this.yearContaining(now, (year) => this.exerciceWindow(year));
  }

  private yearContaining(
    now: Date,
    window: (mandateYear: string) => { from: string; to: string },
  ): string {
    // Local parts, not toISOString(): that is UTC, and an evening in UTC+2
    // would resolve against the next day, which matters on a boundary date.
    const today = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
    const year = now.getFullYear();
    // A window is one year long, so today falls in the one starting this year
    // or the one starting last year. Never neither.
    for (const start of [year, year - 1]) {
      const label = `${start}-${start + 1}`;
      const { from, to } = window(label);
      if (today >= from && today <= to) return label;
    }
    return `${year}-${year + 1}`;
  }

  /**
   * The date window a BDE mandate's books cover. The mandate runs Feb→Feb;
   * the platform convention is 02-15 of the start year → 02-14 of the end
   * year (see mandate report).
   */
  mandateWindow(mandateYear: string): { from: string; to: string } {
    const { start, end } = this.parseMandate(mandateYear);
    return { from: `${start}-02-15`, to: `${end}-02-14` };
  }

  /**
   * The date window an ASSOCIATION's own accounts cover: 1 Sept to 31 Aug.
   *
   * Distinct from `mandateWindow` above, which is the BDE's books convention
   * (Feb 15 → Feb 14, anchored on the election). An association is legally
   * independent and its exercice comptable is the academic year, which is also
   * when its own team actually changes over.
   *
   * The YEAR LABEL is shared with the mandate: `currentForOrg` rolls both over
   * in August, so "2026-2027" names the same period to both calendars and only
   * the window differs. That is why this is four lines beside `mandateWindow`
   * rather than a second year concept.
   */
  exerciceWindow(mandateYear: string): { from: string; to: string } {
    const { start, end } = this.parseMandate(mandateYear);
    return { from: `${start}-09-01`, to: `${end}-08-31` };
  }

  parseMandate(input: string): { start: number; end: number } {
    const m = MANDATE_RE.exec(input);
    if (!m) {
      throw new BadRequestException(
        `Année de mandat invalide : « ${input} ». Format attendu AAAA-AAAA, par exemple 2026-2027.`,
      );
    }
    const start = Number(m[1]);
    const end = Number(m[2]);
    if (end !== start + 1) {
      throw new BadRequestException(
        `Les deux années doivent se suivre : « ${input} ». Par exemple 2026-2027.`,
      );
    }
    return { start, end };
  }

  private computeMandate(now: Date, cutoverMonth: number): string {
    const y = now.getFullYear();
    const start = now.getMonth() < cutoverMonth ? y - 1 : y;
    return `${start}-${start + 1}`;
  }
}
