import { describe, expect, it } from "vitest";
import { computeQuorum } from "./quorum";

const tally = (present: number, represented = 0) => ({ present, represented });

describe("computeQuorum", () => {
  describe("no rule", () => {
    it("returns null when the meeting carries no quorum", () => {
      expect(computeQuorum({ numerator: null, denominator: null }, 15, tally(15))).toBeNull();
    });

    it("returns null rather than dividing by zero on a denominator of 0", () => {
      expect(computeQuorum({ numerator: 1, denominator: 0 }, 15, tally(15))).toBeNull();
    });

    it("returns null on half a rule, which the CHECK also refuses", () => {
      expect(computeQuorum({ numerator: 1, denominator: null }, 15, tally(15))).toBeNull();
      expect(computeQuorum({ numerator: null, denominator: 2 }, 15, tally(15))).toBeNull();
    });
  });

  describe("the boundary", () => {
    it("rounds up: a half of 15 needs 8, not 7", () => {
      const out = computeQuorum({ numerator: 1, denominator: 2 }, 15, tally(8))!;
      expect(out.required).toBe(8);
      expect(out.met).toBe(true);
      expect(computeQuorum({ numerator: 1, denominator: 2 }, 15, tally(7))!.met).toBe(false);
    });

    it("is exact on an even split: a half of 20 needs 10", () => {
      expect(computeQuorum({ numerator: 1, denominator: 2 }, 20, tally(10))!.met).toBe(true);
      expect(computeQuorum({ numerator: 1, denominator: 2 }, 20, tally(9))!.met).toBe(false);
      expect(computeQuorum({ numerator: 1, denominator: 2 }, 20, tally(10))!.required).toBe(10);
    });

    it("handles two thirds, the usual AGE rule", () => {
      expect(computeQuorum({ numerator: 2, denominator: 3 }, 15, tally(10))!.required).toBe(10);
      expect(computeQuorum({ numerator: 2, denominator: 3 }, 16, tally(11))!.required).toBe(11);
      expect(computeQuorum({ numerator: 2, denominator: 3 }, 16, tally(10))!.met).toBe(false);
    });

    /**
     * The reason the comparison is cross-multiplied and not divided. On a
     * float path `counted >= electorate * n / d` can admit one member too few
     * for inputs where the quotient is not exactly representable.
     */
    it("never lets a member short through on a repeating fraction", () => {
      for (let electorate = 1; electorate <= 200; electorate += 1) {
        const required = computeQuorum(
          { numerator: 1, denominator: 3 },
          electorate,
          tally(0),
        )!.required;
        expect(
          computeQuorum({ numerator: 1, denominator: 3 }, electorate, tally(required))!.met,
        ).toBe(true);
        if (required > 0) {
          expect(
            computeQuorum({ numerator: 1, denominator: 3 }, electorate, tally(required - 1))!.met,
          ).toBe(false);
        }
      }
    });
  });

  describe("procurations", () => {
    it("counts représentés alongside présents", () => {
      const out = computeQuorum({ numerator: 1, denominator: 2 }, 15, tally(5, 3))!;
      expect(out.counted).toBe(8);
      expect(out.met).toBe(true);
    });

    it("keeps présents and représentés separately reportable", () => {
      const out = computeQuorum({ numerator: 1, denominator: 2 }, 15, tally(5, 3))!;
      expect(out.present).toBe(5);
      expect(out.represented).toBe(3);
    });
  });

  /**
   * Without the electorate guard this reports 0 >= 0 and claims the assembly was
   * quorate, which is the one wrong answer that could end up quoted in a procès
   * verbal.
   */
  it("never declares an empty roster quorate", () => {
    const out = computeQuorum({ numerator: 1, denominator: 2 }, 0, tally(0))!;
    expect(out.required).toBe(0);
    expect(out.met).toBe(false);
  });
});
