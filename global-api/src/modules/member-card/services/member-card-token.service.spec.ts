import { beforeEach, describe, expect, it } from "vitest";
import { UnauthorizedException } from "@nestjs/common";
import { MEMBER_CARD_TOKEN_TTL_SECONDS, MemberCardTokenService } from "./member-card-token.service";

const SECRET = "a".repeat(64); // 32 bytes hex
const OTHER_SECRET = "b".repeat(64);

function withSecret<T>(secret: string | undefined, fn: () => T): T {
  const prev = process.env.MEMBER_CARD_TOKEN_SECRET;
  if (secret === undefined) delete process.env.MEMBER_CARD_TOKEN_SECRET;
  else process.env.MEMBER_CARD_TOKEN_SECRET = secret;
  try {
    return fn();
  } finally {
    if (prev === undefined) delete process.env.MEMBER_CARD_TOKEN_SECRET;
    else process.env.MEMBER_CARD_TOKEN_SECRET = prev;
  }
}

describe("MemberCardTokenService", () => {
  let svc: MemberCardTokenService;
  beforeEach(() => {
    svc = withSecret(SECRET, () => new MemberCardTokenService());
  });

  it("throws at construction when the secret is missing or the wrong length", () => {
    expect(() => withSecret(undefined, () => new MemberCardTokenService())).toThrow(/required/);
    expect(() => withSecret("abcd", () => new MemberCardTokenService())).toThrow(/32 bytes/);
  });

  it("round-trips a freshly minted token", () => {
    const { token, expiresAt } = svc.mint("student-123");
    expect(svc.verify(token)).toEqual({ studentId: "student-123" });
    expect(expiresAt.getTime()).toBeGreaterThan(Date.now());
  });

  it("rejects an expired token", () => {
    const past = new Date(Date.now() - (MEMBER_CARD_TOKEN_TTL_SECONDS + 5) * 1000);
    const { token } = svc.mint("student-123", past);
    expect(() => svc.verify(token)).toThrow(UnauthorizedException);
  });

  it("accepts a token right up to (but not past) its expiry", () => {
    const now = new Date();
    const { token } = svc.mint("s", now);
    const justBefore = new Date(now.getTime() + (MEMBER_CARD_TOKEN_TTL_SECONDS - 1) * 1000);
    expect(svc.verify(token, justBefore)).toEqual({ studentId: "s" });
    const justAfter = new Date(now.getTime() + (MEMBER_CARD_TOKEN_TTL_SECONDS + 1) * 1000);
    expect(() => svc.verify(token, justAfter)).toThrow(UnauthorizedException);
  });

  it("rejects a token signed with a different secret (forgery)", () => {
    const other = withSecret(OTHER_SECRET, () => new MemberCardTokenService());
    const { token } = other.mint("student-123");
    expect(() => svc.verify(token)).toThrow(UnauthorizedException);
  });

  it("rejects a tampered payload (signature no longer matches)", () => {
    const { token } = svc.mint("student-123");
    const sig = token.split(".")[1];
    // Attacker swaps in a "victim" studentId with a far-future expiry, keeping
    // the original signature — the recomputed HMAC no longer matches.
    const forgedBody = Buffer.from(
      JSON.stringify({ v: 1, s: "victim", i: 0, e: 9_999_999_999 }),
      "utf8",
    ).toString("base64url");
    expect(() => svc.verify(`${forgedBody}.${sig}`)).toThrow(UnauthorizedException);
  });

  it("rejects malformed tokens without throwing a non-401", () => {
    for (const bad of ["", "abc", "a.b.c", ".", "onlybody.", ".onlysig", "💥.💥"]) {
      expect(() => svc.verify(bad)).toThrow(UnauthorizedException);
    }
  });

  it("rejects an oversized-but-well-formed-looking token cheaply", () => {
    const huge = `${"A".repeat(5000)}.${"B".repeat(5000)}`;
    expect(() => svc.verify(huge)).toThrow(UnauthorizedException);
  });
});
