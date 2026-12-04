import { describe, expect, it } from "vitest";
import { normalizedFullName } from "@common/text/name-normalize";
import {
  autoDecision,
  derivedSchoolEmails,
  MatchTier,
  nameDistance,
  scoreCandidates,
  type MatchableStudent,
} from "./student-match";

let seq = 0;
function student(over: Partial<MatchableStudent> & { firstName: string; lastName: string }) {
  return {
    id: `s${++seq}`,
    normalizedFullName: normalizedFullName(over.firstName, over.lastName),
    promotion: null,
    schoolEmail: null,
    personalEmail: null,
    phone: null,
    isClaimed: true,
    createdAt: "2026-09-01T00:00:00.000Z",
    ...over,
  } satisfies MatchableStudent;
}

const NILS = { firstName: "Nils", lastName: "PETEIL", promotion: "5A", phone: "0783771577" };

describe("scoreCandidates", () => {
  it("ranks an exact name and promotion above a name alone", () => {
    const students = [
      student({ firstName: "Nils", lastName: "Peteil", promotion: "3A" }),
      student({ firstName: "Nils", lastName: "Peteil", promotion: "5A" }),
    ];
    const [first, second] = scoreCandidates(NILS, students);
    expect(first.tier).toBe(MatchTier.NAME_PROMO);
    expect(first.promotion).toBe("5A");
    expect(second.tier).toBe(MatchTier.NAME_ONLY);
  });

  it("matches accents and case, since the sheet was typed by hand", () => {
    const students = [student({ firstName: "Léa", lastName: "Dupont", promotion: "4A" })];
    const found = scoreCandidates(
      { firstName: "LEA", lastName: "DUPONT", promotion: "4A", phone: null },
      students,
    );
    expect(found).toHaveLength(1);
    expect(found[0].tier).toBe(MatchTier.NAME_PROMO);
  });

  it("offers a near-miss on the name only inside the same promotion", () => {
    const students = [
      student({ firstName: "Nils", lastName: "Peteuil", promotion: "5A" }),
      student({ firstName: "Nils", lastName: "Peteuil", promotion: "2A" }),
    ];
    const found = scoreCandidates(NILS, students);
    expect(found).toHaveLength(1);
    expect(found[0].tier).toBe(MatchTier.NAME_FUZZY);
    expect(found[0].promotion).toBe("5A");
  });

  it("uses a derived school address when the record still carries one", () => {
    const students = [
      student({
        firstName: "Autre",
        lastName: "Nom",
        schoolEmail: "nils.peteil@insa-hdf.fr",
      }),
    ];
    const found = scoreCandidates(NILS, students);
    expect(found[0].tier).toBe(MatchTier.SCHOOL_EMAIL);
  });

  it("never matches on a personal address, which cannot be derived", () => {
    const students = [
      student({ firstName: "Autre", lastName: "Nom", personalEmail: "nils.peteil@gmail.com" }),
    ];
    expect(scoreCandidates(NILS, students)).toHaveLength(0);
  });

  it("marks a phone hit without letting it stand as a match on its own", () => {
    const strangerWithSamePhone = student({
      firstName: "Autre",
      lastName: "Personne",
      promotion: "5A",
      phone: "0783771577",
    });
    expect(scoreCandidates(NILS, [strangerWithSamePhone])).toHaveLength(0);

    const namesake = student({
      firstName: "Nils",
      lastName: "Peteil",
      promotion: "5A",
      phone: "06 12 34 56 78",
    });
    const withPhone = student({
      firstName: "Nils",
      lastName: "Peteil",
      promotion: "5A",
      phone: "783771577",
    });
    const ranked = scoreCandidates(NILS, [namesake, withPhone]);
    expect(ranked[0].studentId).toBe(withPhone.id);
    expect(ranked[0].phoneMatches).toBe(true);
    expect(ranked[1].phoneMatches).toBe(false);
  });

  it("flags a different phone, ranks it last, and treats a missing one as nothing", () => {
    const otherNumber = student({
      firstName: "Nils",
      lastName: "Peteil",
      promotion: "5A",
      phone: "06 12 34 56 78",
    });
    const noNumber = student({ firstName: "Nils", lastName: "Peteil", promotion: "5A" });
    const ranked = scoreCandidates(NILS, [otherNumber, noNumber]);
    expect(ranked.map((c) => c.studentId)).toEqual([noNumber.id, otherNumber.id]);
    expect(ranked[0].phoneDiffers).toBe(false);
    expect(ranked[1].phoneDiffers).toBe(true);

    const sheetWithoutPhone = scoreCandidates({ ...NILS, phone: null }, [otherNumber]);
    expect(sheetWithoutPhone[0].phoneDiffers).toBe(false);
  });
});

describe("autoDecision", () => {
  it("attaches on a lone exact name and promotion", () => {
    const students = [student({ firstName: "Nils", lastName: "Peteil", promotion: "5A" })];
    expect(autoDecision(scoreCandidates(NILS, students))).toEqual({
      decision: "ATTACH",
      studentId: students[0].id,
      tier: MatchTier.NAME_PROMO,
    });
  });

  it("refuses when two people share the winning tier", () => {
    const students = [
      student({ firstName: "Nils", lastName: "Peteil", promotion: "5A" }),
      student({ firstName: "Nils", lastName: "Peteil", promotion: "5A" }),
    ];
    expect(autoDecision(scoreCandidates(NILS, students))).toEqual({ decision: "PENDING" });
  });

  it("never attaches on a name alone, even as the only candidate", () => {
    // The rule resolver step 4 already enforces. A single name hit is a
    // question, because homonyms exist and students can edit their own names.
    const students = [student({ firstName: "Nils", lastName: "Peteil", promotion: null })];
    const ranked = scoreCandidates(NILS, students);
    expect(ranked[0].tier).toBe(MatchTier.NAME_ONLY);
    expect(autoDecision(ranked)).toEqual({ decision: "PENDING" });
  });

  it("never attaches on a near-miss", () => {
    const students = [student({ firstName: "Nils", lastName: "Peteuil", promotion: "5A" })];
    expect(autoDecision(scoreCandidates(NILS, students))).toEqual({ decision: "PENDING" });
  });

  it("does not auto-attach a row whose own promotion is missing", () => {
    const students = [student({ firstName: "Nils", lastName: "Peteil", promotion: "5A" })];
    const ranked = scoreCandidates({ ...NILS, promotion: null }, students);
    expect(ranked[0].tier).toBe(MatchTier.NAME_ONLY);
    expect(autoDecision(ranked)).toEqual({ decision: "PENDING" });
  });

  it("lets a lone email hit win over a crowded name tier", () => {
    const students = [
      student({ firstName: "Nils", lastName: "Peteil", schoolEmail: "nils.peteil@insa-hdf.fr" }),
      student({ firstName: "Nils", lastName: "Peteil", promotion: "5A" }),
      student({ firstName: "Nils", lastName: "Peteil", promotion: "5A" }),
    ];
    const decision = autoDecision(scoreCandidates(NILS, students));
    expect(decision).toMatchObject({ decision: "ATTACH", tier: MatchTier.SCHOOL_EMAIL });
  });

  it("stays pending when nothing matches", () => {
    expect(autoDecision([])).toEqual({ decision: "PENDING" });
  });
});

describe("helpers", () => {
  it("probes every plausible spelling of a compound name", () => {
    const forms = derivedSchoolEmails("Jean-Baptiste", "Le Gall");
    expect(forms).toEqual(
      expect.arrayContaining([
        "jean-baptiste.le-gall@insa-hdf.fr",
        "jeanbaptiste.legall@insa-hdf.fr",
        "jean-baptiste.legall@insa-hdf.fr",
        "jeanbaptiste.le-gall@insa-hdf.fr",
      ]),
    );
  });

  it("bounds the name distance instead of ranking every stranger", () => {
    expect(nameDistance("peteil", "peteuil")).toBe(1);
    expect(nameDistance("peteil", "peteil")).toBe(0);
    expect(nameDistance("peteil", "dupont")).toBeGreaterThan(2);
  });
});
