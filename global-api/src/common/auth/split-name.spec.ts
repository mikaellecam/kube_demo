import { describe, expect, it } from "vitest";
import { splitName } from "./split-name";

describe("splitName", () => {
  it("splits a plain two-token name", () => {
    expect(splitName("Achille Mortier")).toEqual({
      firstName: "Achille",
      lastName: "Mortier",
    });
  });

  // Every one of these is a real shape from the Authentik export. They are the
  // cases the previous last-token rule got wrong.
  it.each([
    ["Mikael Le Cam", "Mikael", "Le Cam"],
    ["Ismael de la Rosa Pérez", "Ismael", "de la Rosa Pérez"],
    ["Camille Prieur Delpeyroux", "Camille", "Prieur Delpeyroux"],
    ["Augustin De Degezelle", "Augustin", "De Degezelle"],
    ["Tânia Cyngiser Lopes Conde", "Tânia", "Cyngiser Lopes Conde"],
    ["Siradj CHAOUCH SAAD SAOUD", "Siradj", "CHAOUCH SAAD SAOUD"],
  ])("keeps the compound surname together: %s", (full, firstName, lastName) => {
    expect(splitName(full)).toEqual({ firstName, lastName });
  });

  it("tolerates padding and double spaces", () => {
    expect(splitName("  Célia   Andrade Pascal ")).toEqual({
      firstName: "Célia",
      lastName: "Andrade Pascal",
    });
  });

  // Callers must handle this: `students.last_name` is NOT NULL, so an empty
  // lastName is a refusal, not a row to write.
  it("leaves lastName empty when there is nothing to split", () => {
    expect(splitName("Coeuribou")).toEqual({ firstName: "Coeuribou", lastName: "" });
    expect(splitName("   ")).toEqual({ firstName: "", lastName: "" });
  });
});
