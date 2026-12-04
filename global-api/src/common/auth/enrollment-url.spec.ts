import { afterEach, describe, expect, it } from "vitest";
import { enrollmentFlowUrl } from "./enrollment-url";

const KEYS = ["AUTHENTIK_ISSUER", "ENROLLMENT_FLOW_URL", "ENROLLMENT_FLOW_SLUG"];

afterEach(() => {
  for (const k of KEYS) delete process.env[k];
});

describe("enrollmentFlowUrl", () => {
  it("keeps only the issuer's ORIGIN, dropping its application path", () => {
    // The issuer really is this shape. Naively appending to it would produce
    // /application/o/global-backend-prod/if/flow/..., which 404s.
    process.env.AUTHENTIK_ISSUER = "https://auth.sys.insahdf.fr/application/o/global-backend-prod/";
    expect(enrollmentFlowUrl()).toBe("https://auth.sys.insahdf.fr/if/flow/student-enrollment/");
  });

  it("follows the issuer across environments without a second variable", () => {
    process.env.AUTHENTIK_ISSUER = "https://auth.staging.example.fr/application/o/x/";
    expect(enrollmentFlowUrl()).toContain("https://auth.staging.example.fr/if/flow/");
  });

  it("keeps the trailing slash, which the flow executor expects", () => {
    process.env.AUTHENTIK_ISSUER = "https://auth.sys.insahdf.fr/application/o/x/";
    expect(enrollmentFlowUrl().endsWith("/")).toBe(true);
  });

  it("honours a whole-URL override", () => {
    process.env.AUTHENTIK_ISSUER = "https://auth.sys.insahdf.fr/application/o/x/";
    process.env.ENROLLMENT_FLOW_URL = "https://elsewhere.example/if/flow/autre/";
    expect(enrollmentFlowUrl()).toBe("https://elsewhere.example/if/flow/autre/");
  });

  it("honours a slug override", () => {
    process.env.AUTHENTIK_ISSUER = "https://auth.sys.insahdf.fr/application/o/x/";
    process.env.ENROLLMENT_FLOW_SLUG = "autre-inscription";
    expect(enrollmentFlowUrl()).toBe("https://auth.sys.insahdf.fr/if/flow/autre-inscription/");
  });

  it("treats a blank override as unset rather than as an empty URL", () => {
    // `.env` documents optional settings as `X=`, so blank is what gets copied.
    // Without envOptional this would redirect to the empty string.
    process.env.AUTHENTIK_ISSUER = "https://auth.sys.insahdf.fr/application/o/x/";
    process.env.ENROLLMENT_FLOW_URL = "   ";
    expect(enrollmentFlowUrl()).toBe("https://auth.sys.insahdf.fr/if/flow/student-enrollment/");
  });

  it("throws rather than emitting a relative redirect when the issuer is missing", () => {
    expect(() => enrollmentFlowUrl()).toThrow(/AUTHENTIK_ISSUER/);
  });
});
