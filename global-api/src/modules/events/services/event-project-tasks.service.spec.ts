import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { cleanLabels } from "./event-project-tasks.service";

describe("task labels", () => {
  it("are trimmed, blanks dropped, and one spelling kept per label", () => {
    expect(cleanLabels([" Sono ", "", "sono", "Bar", "  "])).toEqual(["Sono", "Bar"]);
  });

  it("default to none", () => {
    expect(cleanLabels(undefined)).toEqual([]);
  });
});

/**
 * Task titles reach every BDE member, so no live task may hang on a restricted
 * deal (GENERAL-177). Pin each way a link can appear.
 */
describe("deal deadlines never reveal a restricted deal", () => {
  const src = readFileSync(join(__dirname, "event-project-tasks.service.ts"), "utf8");
  const method = (name: string) => {
    const start = src.indexOf(`\n  async ${name}(`);
    return src.slice(start, src.indexOf("\n  }\n", start));
  };

  it.each(["create", "update"])("%s checks the deal before linking", (name) => {
    expect(method(name)).toMatch(/this\.assertDeadlineDeal\(projectId, dto\.vendorDealId, user\)/);
  });

  it("restore drops a link to a deal deleted or restricted since", () => {
    expect(method("restore")).toMatch(/this\.unlinkHiddenDeal\(taskId\)/);
  });

  it("the task view never names a restricted deal", () => {
    expect(src).toMatch(/eq\(eventProjectVendorDeals\.restricted, false\)/);
  });
});
