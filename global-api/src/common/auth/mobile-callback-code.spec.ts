import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { betterAuth } from "better-auth";
import { memoryAdapter } from "better-auth/adapters/memory";
import { expo } from "@better-auth/expo";
import {
  challengeFor,
  mobileCallbackCode,
  mobileCallbackRedirect,
  MOBILE_CODE_TTL_SECONDS,
  redeemedCookie,
} from "./better-auth";
import type { AppLinkConfig } from "./app-link";

/**
 * GENERAL-120: the mobile OAuth callback carries a code bound to the app's
 * verifier, never the session cookie itself.
 */
const APP_LINK = "https://api.sys.insahdf.fr/app/auth-callback";
const appLink: AppLinkConfig = {
  url: new URL(APP_LINK),
  packageName: "com.bdeinsahdf.mobile",
  fingerprints: [],
};
const target = { appLink, isTrustedOrigin: (url: string) => url.startsWith("bdi://") };
const SESSION = "__Secure-better-auth.session_token=abc.sig; Path=/; HttpOnly; Secure";
const verifier = "f".repeat(64);
const cc = challengeFor(verifier);

function minter() {
  const minted: { challenge: string; setCookie: string }[] = [];
  const mint = (challenge: string, setCookie: string) => {
    minted.push({ challenge, setCookie });
    return Promise.resolve("CODE");
  };
  return { minted, mint };
}

describe("mobileCallbackRedirect", () => {
  it("swaps the cookie for a code on the App Link, bound to the challenge", async () => {
    const { minted, mint } = minter();
    const location = `${APP_LINK}?cc=${cc}`;
    const out = await mobileCallbackRedirect(location, SESSION, target, mint);
    expect(out).toBe(`${location}&code=CODE`);
    expect(minted).toEqual([{ challenge: cc, setCookie: SESSION }]);
  });

  // expo() has already put the session on the custom-scheme redirect by the time
  // this runs; leaving it there would defeat the whole change.
  it("strips the cookie expo() put on bdi:// and adds the code", async () => {
    const { mint } = minter();
    const location = `bdi:///?cc=${cc}&cookie=${encodeURIComponent(SESSION)}`;
    const out = await mobileCallbackRedirect(location, SESSION, target, mint);
    expect(out).toBe(`bdi:///?cc=${cc}&code=CODE`);
  });

  // Android's expo-web-browser polyfill only resolves when the redirect
  // startsWith the callback the app passed, `?cc=` included.
  it("keeps the app's callback URL as a prefix of the redirect", async () => {
    const { mint } = minter();
    for (const callback of [`${APP_LINK}?cc=${cc}`, `bdi:///?cc=${cc}`]) {
      const out = await mobileCallbackRedirect(callback, SESSION, target, mint);
      expect(out?.startsWith(callback)).toBe(true);
    }
  });

  it("gives a callback without a challenge no session, on either target", async () => {
    const { minted, mint } = minter();
    const expoCookie = `bdi:///?cookie=${encodeURIComponent(SESSION)}`;
    for (const callback of [APP_LINK, expoCookie]) {
      const params = new URL((await mobileCallbackRedirect(callback, SESSION, target, mint))!)
        .searchParams;
      expect(params.has("cookie")).toBe(false);
      expect(params.has("code")).toBe(false);
    }
    expect(minted).toEqual([]);
  });

  it("does nothing when the response carries no session", async () => {
    const { mint } = minter();
    const stateOnly = "__Secure-better-auth.state=; Max-Age=0";
    expect(
      await mobileCallbackRedirect(`${APP_LINK}?cc=${cc}`, stateOnly, target, mint),
    ).toBeNull();
    expect(await mobileCallbackRedirect(`${APP_LINK}?cc=${cc}`, null, target, mint)).toBeNull();
  });

  it("never touches any other redirect", async () => {
    const { minted, mint } = minter();
    for (const location of [
      `https://dashboard.sys.insahdf.fr/?cc=${cc}`,
      `${APP_LINK}-evil?cc=${cc}`,
      `https://evil.example/app/auth-callback?cc=${cc}`,
      `evil:///?cc=${cc}`,
      "not a url",
    ]) {
      expect(await mobileCallbackRedirect(location, SESSION, target, mint)).toBeNull();
    }
    expect(minted).toEqual([]);
  });
});

describe("redeemedCookie", () => {
  const stored = (ageSeconds = 0) => ({
    value: JSON.stringify({ challenge: cc, cookie: SESSION }),
    expiresAt: new Date(Date.now() + (MOBILE_CODE_TTL_SECONDS - ageSeconds) * 1000),
  });

  it("releases the cookie for the verifier that made the challenge", () => {
    expect(redeemedCookie(stored(), verifier)).toBe(SESSION);
  });

  // The attack: an app that intercepted the callback has the code, not the verifier.
  it("refuses any other verifier, including the challenge itself", () => {
    expect(redeemedCookie(stored(), "0".repeat(64))).toBeNull();
    expect(redeemedCookie(stored(), cc)).toBeNull();
  });

  it("refuses an expired or unknown code", () => {
    expect(redeemedCookie(stored(MOBILE_CODE_TTL_SECONDS + 1), verifier)).toBeNull();
    expect(redeemedCookie(null, verifier)).toBeNull();
  });

  it("is short-lived", () => {
    expect(MOBILE_CODE_TTL_SECONDS).toBeLessThanOrEqual(120);
  });
});

/**
 * The real route inside a real better-auth (in-memory adapter): body parsing
 * with no schema, the expo-origin check, and the Set-Cookie reaching the
 * response. A better-auth bump that breaks any of them fails here.
 */
describe("POST /mobile/redeem-code", () => {
  const auth = betterAuth({
    baseURL: "http://localhost:8001",
    secret: "test-secret-that-is-long-enough-32ch",
    database: memoryAdapter({ user: [], session: [], account: [], verification: [] }),
    trustedOrigins: ["bdi://"],
    plugins: [expo(), mobileCallbackCode(null)],
  });

  async function store(code: string) {
    const ctx = await auth.$context;
    await ctx.internalAdapter.createVerificationValue({
      identifier: `mobile-callback-code:${code}`,
      value: JSON.stringify({ challenge: cc, cookie: SESSION }),
      expiresAt: new Date(Date.now() + MOBILE_CODE_TTL_SECONDS * 1000),
    });
  }

  const redeem = (body: unknown) =>
    auth.handler(
      new Request("http://localhost:8001/api/auth/mobile/redeem-code", {
        method: "POST",
        headers: { "content-type": "application/json", "expo-origin": "bdi://" },
        body: JSON.stringify(body),
      }),
    );

  it("answers the right verifier with the session as a Set-Cookie, once", async () => {
    await store("A");
    const ok = await redeem({ code: "A", verifier });
    expect(ok.status).toBe(200);
    expect(ok.headers.get("set-cookie")).toBe(SESSION);
    expect((await redeem({ code: "A", verifier })).status).toBe(401);
  });

  it("burns the code on a wrong verifier", async () => {
    await store("B");
    expect((await redeem({ code: "B", verifier: "0".repeat(64) })).status).toBe(401);
    expect((await redeem({ code: "B", verifier })).status).toBe(401);
  });

  it("gives a malformed body the same answer as a bad code", async () => {
    expect((await redeem({ code: 1 })).status).toBe(401);
  });
});

describe("mobile callback wiring", () => {
  const betterAuth = readFileSync(join(__dirname, "better-auth.ts"), "utf8");

  // After-hooks run in plugin order; before expo() it would never see the
  // `?cookie=` that plugin adds to bdi:// redirects.
  it("runs after expo()", () => {
    const plugins = betterAuth.slice(betterAuth.indexOf("plugins: ["));
    expect(plugins.indexOf("mobileCallbackCode(appLink)")).toBeGreaterThan(
      plugins.indexOf("expo()"),
    );
  });

  it("burns a code on any redeem attempt, before checking the verifier", () => {
    const redeem = betterAuth.slice(betterAuth.indexOf('"/mobile/redeem-code"'));
    expect(redeem.indexOf("deleteVerificationByIdentifier")).toBeLessThan(
      redeem.indexOf("redeemedCookie(stored"),
    );
  });
});
