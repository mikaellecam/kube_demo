import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * A copy never hands someone restricted contents they cannot see on the source
 * (GENERAL-173). Pin that both restricted tables are read through that check,
 * and that the people tables are never read at all.
 */
describe("project copy", () => {
  const src = readFileSync(join(__dirname, "event-project-copy.service.ts"), "utf8");

  it("decides restricted visibility on the source", () => {
    expect(src).toMatch(/this\.projects\.canSeeRestricted\(user, sourceId\)/);
  });

  it.each([
    ["deals", /visible\(eventProjectVendorDeals\.restricted\)/],
    ["documents", /canSeeRestricted \? undefined : eq\(eventProjectDocuments\.restricted, false\)/],
  ])("filters restricted %s", (_, pattern) => {
    expect(src).toMatch(pattern);
  });

  it("never reads assignees, responsables or app events", () => {
    const code = src.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
    expect(code).not.toMatch(/Assignees|eventProjectResponsables|\bevents\b|registrations/);
  });
});
