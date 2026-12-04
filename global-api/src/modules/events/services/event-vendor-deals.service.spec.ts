import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { money } from "./event-vendor-deals.service";

/**
 * Restricted deals (GENERAL-171) exist only for the bureau and the project's
 * responsables; the rule lives in this service. Pin that every public method
 * reaches it, so a new one cannot skip it.
 */
describe("every vendor deal route goes through the restricted check", () => {
  const src = readFileSync(join(__dirname, "event-vendor-deals.service.ts"), "utf8");
  const classSrc = src.slice(src.indexOf("export class EventVendorDealsService"));
  const body = classSrc.slice(0, classSrc.indexOf("\n}\n"));
  const publicMethods = [...body.matchAll(/\n {2}async ([a-zA-Z]+)\(/g)].map((m) => m[1]);

  it("finds the public methods", () => {
    expect(publicMethods).toEqual(
      expect.arrayContaining([
        "list",
        "create",
        "update",
        "remove",
        "trash",
        "restore",
        "historyForVendor",
      ]),
    );
  });

  it.each(publicMethods)("%s checks visibility", (name) => {
    const start = body.indexOf(`\n  async ${name}(`);
    const next = body.slice(start + 1).search(/\n {2}(?:async |private |\/\/ ──|\/\*\*)/);
    const method = body.slice(start, start + 1 + next);
    expect(method).toMatch(/this\.(requireDeal|projects\.canSeeRestricted|assertMayRestrict)\(/);
  });
});

describe("deal amounts", () => {
  it("are stored as two-decimal strings, null clears", () => {
    expect(money(1200)).toBe("1200.00");
    expect(money(99.5)).toBe("99.50");
    expect(money(null)).toBeNull();
    expect(money(undefined)).toBeNull();
  });
});
