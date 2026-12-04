import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Restricted documents (GENERAL-165) exist only for the bureau and the project's
 * responsables, and the rule lives in this service, not in a guard. Pin that
 * every public method still reaches it, so a new one cannot quietly skip it.
 */
describe("every documents route goes through the restricted check", () => {
  const src = readFileSync(join(__dirname, "event-project-documents.service.ts"), "utf8");
  const body = src.slice(src.indexOf("export class EventProjectDocumentsService"));
  const publicMethods = [...body.matchAll(/\n {2}(?:async )?([a-zA-Z]+)\(/g)]
    .map((m) => m[1])
    .filter((name) => name !== "constructor");

  /** Exempt on purpose: names in use anywhere, and a stream for an already-checked file. */
  const EXEMPT = new Set(["categories", "openFile"]);

  it("finds the public methods", () => {
    expect(publicMethods).toEqual(
      expect.arrayContaining([
        "list",
        "create",
        "update",
        "remove",
        "trash",
        "restore",
        "versions",
        "addVersion",
        "fileFor",
      ]),
    );
  });

  it.each(publicMethods.filter((m) => !EXEMPT.has(m)))("%s checks visibility", (name) => {
    const start = body.indexOf(`\n  async ${name}(`);
    const next = body.slice(start + 1).search(/\n {2}(?:async |private |\/\/ ──|openFile)/);
    const method = body.slice(start, start + 1 + next);
    expect(method).toMatch(
      /this\.(requireDocument|projects\.canSeeRestricted|assertMayRestrict)\(/,
    );
  });
});

describe("written document content (GENERAL-166)", () => {
  it("is a TipTap doc of bounded size, nothing else", async () => {
    const { assertContent } = await import("./written-content");
    const ok = { type: "doc" as const, content: [{ type: "paragraph" }] };
    expect(assertContent(ok)).toBe(ok);
    expect(() => assertContent({ type: "html" } as never)).toThrow();
    expect(() => assertContent({ type: "doc", content: "<p>x</p>" } as never)).toThrow();
    const huge = { type: "doc" as const, content: [{ type: "text", text: "x".repeat(1_600_000) }] };
    expect(() => assertContent(huge)).toThrow();
  });
});
