import { afterEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { assetLinksStatement, isAppLinkCallback, readAppLinkConfig } from "./app-link";
import type { AppLinkConfig } from "./app-link";

const FP_A = "AB:CD:" + Array.from({ length: 30 }, () => "EF").join(":");
const FP_B = "12:34:" + Array.from({ length: 30 }, () => "56").join(":");

const KEYS = ["ANDROID_APP_LINK_URL", "ANDROID_PACKAGE_NAME", "ANDROID_CERT_FINGERPRINTS"] as const;
const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));

function setEnv(env: Partial<Record<(typeof KEYS)[number], string>>) {
  for (const k of KEYS) {
    if (env[k] === undefined) delete process.env[k];
    else process.env[k] = env[k];
  }
}

afterEach(() => {
  for (const k of KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

const config = (url = "https://api.sys.insahdf.fr/app/auth-callback"): AppLinkConfig => ({
  url: new URL(url),
  packageName: "com.bdeinsahdf.mobile",
  fingerprints: [FP_A],
});

describe("readAppLinkConfig", () => {
  it("returns null when nothing is configured, leaving the bdi:// flow untouched", () => {
    setEnv({});
    expect(readAppLinkConfig()).toBeNull();
  });

  // A half-configured App Link looks fine until the callback reaches nobody, on
  // a real device, long after deploy. Fail at boot instead.
  it.each([
    ["url only", { ANDROID_APP_LINK_URL: "https://x.fr/cb" }],
    ["package only", { ANDROID_PACKAGE_NAME: "com.x" }],
    ["fingerprints only", { ANDROID_CERT_FINGERPRINTS: FP_A }],
    [
      "missing fingerprints",
      { ANDROID_APP_LINK_URL: "https://x.fr/cb", ANDROID_PACKAGE_NAME: "com.x" },
    ],
  ])("throws on a partial configuration (%s)", (_label, env) => {
    setEnv(env);
    expect(() => readAppLinkConfig()).toThrow(/partially configured/i);
  });

  it("rejects a non-https callback — http would be interceptable on the wire", () => {
    setEnv({
      ANDROID_APP_LINK_URL: "http://api.sys.insahdf.fr/app/auth-callback",
      ANDROID_PACKAGE_NAME: "com.bdeinsahdf.mobile",
      ANDROID_CERT_FINGERPRINTS: FP_A,
    });
    expect(() => readAppLinkConfig()).toThrow(/must be https/i);
  });

  it.each(["not-a-fingerprint", "AB:CD", FP_A.slice(0, -1), FP_A.replace(/:/g, "")])(
    "rejects a malformed fingerprint %#",
    (fp) => {
      setEnv({
        ANDROID_APP_LINK_URL: "https://api.sys.insahdf.fr/app/auth-callback",
        ANDROID_PACKAGE_NAME: "com.bdeinsahdf.mobile",
        ANDROID_CERT_FINGERPRINTS: fp,
      });
      expect(() => readAppLinkConfig()).toThrow(/fingerprint/i);
    },
  );

  it("accepts several fingerprints (upload key + Play App Signing)", () => {
    setEnv({
      ANDROID_APP_LINK_URL: "https://api.sys.insahdf.fr/app/auth-callback",
      ANDROID_PACKAGE_NAME: "com.bdeinsahdf.mobile",
      ANDROID_CERT_FINGERPRINTS: `${FP_A}, ${FP_B.toLowerCase()}`,
    });
    const parsed = readAppLinkConfig();
    expect(parsed?.fingerprints).toEqual([FP_A, FP_B]);
  });
});

/**
 * This predicate is the ONLY thing standing between "attach a session cookie to
 * a redirect" and "do not". Anything it wrongly accepts becomes a session
 * disclosure endpoint, so the near-miss cases matter more than the happy path.
 */
describe("isAppLinkCallback", () => {
  it("accepts the exact configured callback", () => {
    expect(isAppLinkCallback("https://api.sys.insahdf.fr/app/auth-callback", config())).toBe(true);
  });

  it("accepts it with an OAuth query string attached", () => {
    expect(
      isAppLinkCallback("https://api.sys.insahdf.fr/app/auth-callback?state=xyz", config()),
    ).toBe(true);
  });

  it.each([
    ["a different host", "https://evil.example/app/auth-callback"],
    ["a lookalike host", "https://api.sys.insahdf.fr.evil.example/app/auth-callback"],
    ["a subdomain", "https://x.api.sys.insahdf.fr/app/auth-callback"],
    ["http instead of https", "http://api.sys.insahdf.fr/app/auth-callback"],
    ["a longer path (prefix match would pass)", "https://api.sys.insahdf.fr/app/auth-callback/x"],
    ["a sibling path", "https://api.sys.insahdf.fr/app/auth-callback-evil"],
    ["a different path", "https://api.sys.insahdf.fr/other"],
    ["userinfo trickery", "https://api.sys.insahdf.fr@evil.example/app/auth-callback"],
    ["an explicit port", "https://api.sys.insahdf.fr:8443/app/auth-callback"],
    ["the custom scheme", "bdi:///"],
    ["not a URL at all", "not a url"],
    ["empty", ""],
  ])("rejects %s", (_label, location) => {
    expect(isAppLinkCallback(location, config())).toBe(false);
  });
});

describe("assetLinksStatement", () => {
  it("emits the statement shape Android expects", () => {
    const [statement] = assetLinksStatement({ ...config(), fingerprints: [FP_A, FP_B] });
    expect(statement.relation).toEqual(["delegate_permission/common.handle_all_urls"]);
    expect(statement.target.namespace).toBe("android_app");
    expect(statement.target.package_name).toBe("com.bdeinsahdf.mobile");
    expect(statement.target.sha256_cert_fingerprints).toEqual([FP_A, FP_B]);
  });
});

/**
 * Variant schemes must be trusted or that variant cannot sign in at all.
 *
 * The app ships one deep-link scheme per variant and the better-auth Expo
 * client sends it as `expo-origin` on every request; an untrusted value is a
 * 403 INVALID_ORIGIN. This regressed once already, when the scheme was made
 * variant-specific in the app without updating the server.
 */
describe("mobile scheme trust", () => {
  const src = readFileSync(join(__dirname, "better-auth.ts"), "utf8");

  it("expands every configured scheme into trustedOrigins", () => {
    expect(src).toMatch(/mobileSchemes\.flatMap\(\(s\) => \[`\$\{s\}:\/\/`, `\$\{s\}:\/\/\*`\]\)/);
  });

  it("does not hardcode bdi:// any more", () => {
    expect(src).not.toMatch(/^\s*"bdi:\/\/",\s*$/m);
  });

  it("defaults to bdi alone in production, all variants otherwise", () => {
    expect(src).toMatch(/\["bdi"\]\s*:\s*\["bdi", "bdi-dev", "bdi-staging"\]/);
  });

  it("is overridable per environment, and blank reads as unset", () => {
    // envList (not `??`) so that MOBILE_APP_SCHEMES= in a .env file falls back
    // instead of trusting no scheme at all.
    expect(src).toMatch(/envList\(\s*"MOBILE_APP_SCHEMES"/);
  });

  it("does not trust exp:// dev origins on a deployed box", () => {
    // NODE_ENV is "staging" there, which `!== "production"` wrongly admitted.
    expect(src).toMatch(/NODE_ENV === "development"\s*\?\s*\["exp:\/\//);
  });
});
