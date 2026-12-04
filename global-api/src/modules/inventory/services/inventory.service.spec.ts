import { describe, expect, it } from "vitest";
import { initialVariants, itemLabel, withLegacyDescription } from "./inventory.service";

describe("withLegacyDescription", () => {
  it("keeps the notes when no description is sent", () => {
    expect(withLegacyDescription("1 HS", undefined)).toBe("1 HS");
    expect(withLegacyDescription("1 HS", "   ")).toBe("1 HS");
    expect(withLegacyDescription(null, null)).toBeNull();
  });

  it("appends a description an older client still sends, so nothing is lost", () => {
    expect(withLegacyDescription("1 HS", " Câble fourni ")).toBe("1 HS\n\nCâble fourni");
    expect(withLegacyDescription(null, "Câble fourni")).toBe("Câble fourni");
  });
});

describe("initialVariants", () => {
  it("gives an item created the old way one unlabelled format", () => {
    expect(initialVariants({ quantity: 3 })).toEqual([{ label: null, quantity: 3 }]);
  });

  it("trims labels, and lets a single format go unlabelled", () => {
    expect(initialVariants({ variants: [{ label: "  ", quantity: 2 }] })).toEqual([
      { label: null, quantity: 2 },
    ]);
    expect(
      initialVariants({
        variants: [
          { label: " 1,5 L ", quantity: 12 },
          { label: "1,75 L", quantity: 6 },
        ],
      }),
    ).toEqual([
      { label: "1,5 L", quantity: 12 },
      { label: "1,75 L", quantity: 6 },
    ]);
  });

  it("refuses several formats when one has no label or two share one", () => {
    expect(() =>
      initialVariants({
        variants: [
          { label: "1,5 L", quantity: 1 },
          { label: null, quantity: 1 },
        ],
      }),
    ).toThrow("Donne un nom à chaque format.");
    expect(() =>
      initialVariants({
        variants: [
          { label: "33 cL", quantity: 1 },
          { label: "33 CL ", quantity: 1 },
        ],
      }),
    ).toThrow("Deux formats portent le même nom.");
  });
});

describe("itemLabel", () => {
  it("adds the format only when it has a label", () => {
    expect(itemLabel("Pepsi", "1,5 L")).toBe("Pepsi 1,5 L");
    expect(itemLabel("Enceinte JBL", null)).toBe("Enceinte JBL");
  });
});
