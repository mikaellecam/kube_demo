import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ForbiddenException } from "@nestjs/common";
import type { ExecutionContext } from "@nestjs/common";
import { CsrfOriginGuard } from "./csrf-origin.guard";

const DASHBOARD = "https://bde.insahdf.fr";

function ctx(method: string, origin?: string): ExecutionContext {
  const request = { method, headers: origin === undefined ? {} : { origin } };
  return {
    getType: () => "http",
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;
}

describe("CsrfOriginGuard", () => {
  let guard: CsrfOriginGuard;
  const prev = process.env.FRONTEND_URL;

  beforeEach(() => {
    process.env.FRONTEND_URL = DASHBOARD;
    guard = new CsrfOriginGuard();
  });

  afterEach(() => {
    if (prev === undefined) delete process.env.FRONTEND_URL;
    else process.env.FRONTEND_URL = prev;
  });

  it.each(["GET", "HEAD", "OPTIONS"])("lets safe verb %s through from any origin", (method) => {
    expect(guard.canActivate(ctx(method, "https://evil.example"))).toBe(true);
  });

  it.each(["POST", "PUT", "PATCH", "DELETE"])(
    "rejects %s from a foreign origin — the CSRF case",
    (method) => {
      expect(() => guard.canActivate(ctx(method, "https://evil.example"))).toThrow(
        ForbiddenException,
      );
    },
  );

  it("allows writes from the dashboard origin", () => {
    expect(guard.canActivate(ctx("POST", DASHBOARD))).toBe(true);
  });

  it("ignores a trailing slash and case when comparing origins", () => {
    expect(guard.canActivate(ctx("POST", `${DASHBOARD}/`))).toBe(true);
    expect(guard.canActivate(ctx("POST", DASHBOARD.toUpperCase()))).toBe(true);
  });

  // The native app sets `credentials: "omit"` and attaches the cookie by hand,
  // so it carries no ambient authority — and it sends no Origin at all.
  it("allows a write with no Origin header (native mobile app)", () => {
    expect(guard.canActivate(ctx("POST"))).toBe(true);
  });

  // A *present* `null` origin is attacker-reachable (sandboxed iframe, some
  // redirect chains) and must never be treated like an absent header.
  it("rejects a literal `null` Origin", () => {
    expect(() => guard.canActivate(ctx("POST", "null"))).toThrow(ForbiddenException);
  });

  it("allows the app's own bdi:// scheme", () => {
    expect(guard.canActivate(ctx("POST", "bdi://"))).toBe(true);
  });

  it("rejects an origin that merely prefixes the dashboard one", () => {
    expect(() => guard.canActivate(ctx("POST", `${DASHBOARD}.evil.example`))).toThrow(
      ForbiddenException,
    );
    expect(() => guard.canActivate(ctx("POST", "https://evil.example?x=bdi://"))).toThrow(
      ForbiddenException,
    );
  });
});
