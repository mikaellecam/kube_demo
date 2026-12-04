import { describe, expect, it } from "vitest";
import { distanceMetres, findDuplicateCandidates, nameSimilarity } from "./coloc-duplicates";

const famars = { lat: 50.356611, lng: 3.522278 };

describe("nameSimilarity", () => {
  it("ignores case, accents and the words every coloc name shares", () => {
    expect(nameSimilarity("La Coloc des Étoiles", "coloc etoiles")).toBe(1);
  });

  it("does not match two colocs that only share the generic words", () => {
    expect(nameSimilarity("La Coloc du Moulin", "La Coloc des Pirates")).toBeLessThan(0.5);
  });

  it("catches a typo", () => {
    expect(nameSimilarity("Villa Famars", "Vila Famars")).toBeGreaterThan(0.8);
  });
});

describe("findDuplicateCandidates", () => {
  const pool = [
    { id: "a", kind: "COLOC" as const, name: "Le Bunker", addressLabel: "", ...famars },
    {
      id: "b",
      kind: "REQUEST" as const,
      name: "Villa Famars",
      addressLabel: "",
      lat: 50.33,
      lng: 3.5,
    },
    { id: "c", kind: "COLOC" as const, name: "Autre", addressLabel: "", lat: 50.4, lng: 3.6 },
  ];

  it("flags the same address under another name, and a similar name elsewhere", () => {
    const found = findDuplicateCandidates({ name: "Vila Famars", ...famars }, pool);
    expect(found.map((c) => [c.id, c.reasons])).toEqual([
      ["a", ["ADDRESS"]],
      ["b", ["NAME"]],
    ]);
  });

  it("treats a few metres of geocoding drift as the same address", () => {
    const nearby = { lat: famars.lat + 0.0002, lng: famars.lng };
    expect(distanceMetres(famars, nearby)).toBeLessThan(50);
    expect(findDuplicateCandidates({ name: "X", ...nearby }, pool)[0]?.id).toBe("a");
  });
});
