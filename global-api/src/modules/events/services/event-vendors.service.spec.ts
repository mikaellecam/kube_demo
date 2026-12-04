import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { redactSensitive } from "@common/audit/audit.interceptor";

/**
 * A vendor's restricted notes are the bureau's only (GENERAL-178): every
 * response goes through `view`, every write through the bureau check, and the
 * audit trail never keeps the text.
 */
describe("vendor restricted notes", () => {
  const src = readFileSync(join(__dirname, "event-vendors.service.ts"), "utf8");

  it("every vendor returned is shaped by view()", () => {
    expect(src).not.toMatch(/strip\(/);
    for (const method of ["list", "findOne", "create", "update"]) {
      const start = src.indexOf(`\n  async ${method}(`);
      const body = src.slice(start, src.indexOf("\n  }\n", start));
      expect(body, method).toMatch(/view\(/);
    }
  });

  it("every write checks the bureau first", () => {
    for (const method of ["create", "update"]) {
      const start = src.indexOf(`\n  async ${method}(`);
      const body = src.slice(start, src.indexOf("\n  }\n", start));
      expect(body, method).toMatch(/assertMayWriteRestricted\(dto, user\)/);
    }
  });

  it("is redacted from the audit trail", () => {
    expect(redactSensitive({ name: "DJ Max", restrictedNotes: "tarif négocié" })).toEqual({
      name: "DJ Max",
      restrictedNotes: "[redacted]",
    });
  });
});
