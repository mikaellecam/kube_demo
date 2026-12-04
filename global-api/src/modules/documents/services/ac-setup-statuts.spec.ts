import { describe, expect, it } from "vitest";
import { statutsFiled } from "./ac-setup.service";

/**
 * The Accueil task "Déposer vos statuts" (GENERAL-125).
 *
 * It ticked on scope instead of category, so statuts filed under the current
 * mandate (what the upload dialog offers first) never counted.
 */
describe("statutsFiled", () => {
  const doc = (categorySlug: string, systemLocked = false) => ({ categorySlug, systemLocked });

  it("is true for a statuts filing, whatever the scope", () => {
    expect(statutsFiled([doc("statuts")])).toBe(true);
  });

  it("is false for other categories, permanent ones included", () => {
    expect(statutsFiled([doc("reglement-interieur"), doc("autre")])).toBe(false);
    expect(statutsFiled([])).toBe(false);
  });

  it("never counts a system-locked filing", () => {
    expect(statutsFiled([doc("charte", true)])).toBe(false);
    expect(statutsFiled([doc("statuts", true)])).toBe(false);
  });
});
