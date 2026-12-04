/**
 * The quorum rule, in one place, with no database and no clock.
 *
 * Kept pure so the arithmetic can be tested against the boundary directly. The
 * only thing that decides whether an assembly was quorate is here.
 */

export interface QuorumTally {
  /** Members ticked présent. */
  present: number;
  /**
   * Members away who gave a pouvoir to somebody who IS présent.
   *
   * A pouvoir held by another absentee is void, and the caller is responsible
   * for having already dropped it. Counting it would inflate a figure that is
   * used to declare an assembly valid.
   */
  represented: number;
}

export interface QuorumOutcome {
  numerator: number;
  denominator: number;
  /** Live roster size for the meeting's mandate. */
  electorate: number;
  present: number;
  represented: number;
  /** présents + représentés, which is what the statuts count. */
  counted: number;
  /** Smallest headcount that satisfies the rule. */
  required: number;
  met: boolean;
}

/**
 * Returns null when the meeting carries no rule, which is the normal case for a
 * bureau or pôle meeting and for every assembly recorded before quorum existed.
 * Null means "no rule recorded", never "not quorate", and the two must stay
 * distinguishable all the way to the UI.
 *
 * The comparison is cross-multiplied rather than divided, so it is exact integer
 * arithmetic: a half of 51 members is 25.5, and floating point would let 25
 * through on some inputs and not others.
 */
export function computeQuorum(
  rule: { numerator: number | null; denominator: number | null },
  electorate: number,
  tally: QuorumTally,
): QuorumOutcome | null {
  const { numerator, denominator } = rule;
  if (numerator === null || denominator === null || denominator <= 0) return null;

  const counted = tally.present + tally.represented;
  return {
    numerator,
    denominator,
    electorate,
    present: tally.present,
    represented: tally.represented,
    counted,
    required: Math.ceil((electorate * numerator) / denominator),
    // `electorate > 0` is not defensive noise. Without it an org whose roster is
    // empty reports 0 >= 0 and claims to be quorate, which is the one wrong
    // answer that could be quoted in a procès verbal.
    met: electorate > 0 && counted * denominator >= electorate * numerator,
  };
}
