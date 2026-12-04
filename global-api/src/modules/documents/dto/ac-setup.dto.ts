import type { AcCharterStatusDto } from "./ac-charter.dto";

/**
 * Everything the A&C onboarding checklist derives from, in one payload.
 *
 * The dashboard used to assemble this from eight parallel queries, one per task,
 * which is eight round trips to render one card on the page an association sees
 * first. The facts are all small and all read together, so they are answered
 * together.
 *
 * Deliberately booleans and counts rather than the underlying records: the
 * checklist only ever asks "is this done", and returning the roster, the fiche
 * payload and every document just to count them would move real volume to say
 * very little.
 */
export interface AcSetupDto {
  orgId: string;
  orgName: string;
  orgType: "UMBRELLA" | "CLUB" | "ASSOCIATION";
  /** The address the BDE writes to, including charter reminders. */
  hasContactEmail: boolean;
  hasCurrentMandate: boolean;
  /**
   * The handover has happened and the effectif has not been carried yet.
   *
   * Carried on this payload because otherwise the checklist contradicts itself
   * in exactly that window: `hasCurrentMandate` goes FALSE the day the passation
   * date passes, so the first task would tell a bureau to "enregistrer le mandat
   * en cours" when the thing to do is run the passation, which creates that
   * mandate for them.
   */
  passationOpen: boolean;
  /**
   * The current term has a trésorier of its own, linked or at least named.
   *
   * Not implied by `hasCurrentMandate`. When the BDE names a président, the
   * bootstrap writes that org's first mandate with the trésorier seat held by
   * `OFFICER_UNNAMED`, because the row may not carry an empty officer. So the
   * mandate exists, the first task reads done, and nothing ever asked the
   * président to name the one person who validates the org's money.
   */
  hasTreasurer: boolean;
  /**
   * The current term has a planned handover date.
   *
   * Same gap: the bootstrap leaves it null, and it is the date that later opens
   * the passation, so nothing would have opened for the next bureau.
   */
  hasPassationDate: boolean;
  /**
   * Teams. Counted because defining them is an ORGANIZATIONAL decision that
   * comes before filling a roster, so the checklist asks for it first.
   *
   * There is deliberately no `roleCount` beside it: every org is seeded with
   * eleven roles at creation, so a task for them would be permanently ticked and
   * would only teach people to skim the list.
   */
  poleCount: number;
  memberCount: number;
  /** A live fiche needs BOTH a logo and a description to look like anything. */
  hasFiche: boolean;
  categoryCount: number;
  hasPlace: boolean;
  /**
   * A document in the "statuts" category, whatever its scope, the charter's
   * filing excepted. Not "any PERMANENT document": statuts filed under the
   * current mandate are still the statuts.
   */
  hasStatuts: boolean;
  /** A previous term with documents exists, so rolling them forward is meaningful. */
  canCarryForward: boolean;
  hasCarriedDocuments: boolean;
  charter: AcCharterStatusDto;
}
