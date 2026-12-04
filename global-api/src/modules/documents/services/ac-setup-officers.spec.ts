import { describe, expect, it } from "vitest";
import { OFFICER_UNNAMED } from "@modules/organizations/dto/ac-mandate.dto";
import { treasurerNamed } from "./ac-setup.service";

/**
 * The Accueil task "Nommer votre trésorier".
 *
 * The case that matters is the third one: the BDE naming a président creates the
 * org's first mandate with the trésorier parked on the placeholder, so a column
 * test alone reported the task done and nobody was ever asked.
 */
describe("treasurerNamed", () => {
  const mandate = (treasurerMembershipId: string | null, treasurerName: string | null) => ({
    treasurerMembershipId,
    treasurerName,
  });

  it("is true for a linked trésorier", () => {
    expect(treasurerNamed(mandate("11111111-1111-1111-1111-111111111111", null))).toBe(true);
  });

  it("is true for one named without an account", () => {
    expect(treasurerNamed(mandate(null, "Camille Dubois"))).toBe(true);
  });

  it("is FALSE for the bootstrap placeholder", () => {
    expect(treasurerNamed(mandate(null, OFFICER_UNNAMED))).toBe(false);
    // Whitespace around it is the same seat, still waiting.
    expect(treasurerNamed(mandate(null, `  ${OFFICER_UNNAMED} `))).toBe(false);
  });

  it("is false for an empty seat, and for no mandate at all", () => {
    expect(treasurerNamed(mandate(null, null))).toBe(false);
    expect(treasurerNamed(mandate(null, "   "))).toBe(false);
    expect(treasurerNamed(null)).toBe(false);
  });
});
