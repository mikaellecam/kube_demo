import { afterEach, describe, expect, it } from "vitest";
import { isSchoolEmail, schoolEmailDomains } from "./school-domains";

const KEY = "SCHOOL_EMAIL_DOMAINS";

afterEach(() => {
  delete process.env[KEY];
});

describe("schoolEmailDomains", () => {
  it("defaults to the INSA domain", () => {
    expect(schoolEmailDomains()).toEqual(["insa-hdf.fr"]);
  });

  it("reads a comma-separated list", () => {
    process.env[KEY] = "insa-hdf.fr, uphf.fr";
    expect(schoolEmailDomains()).toEqual(["insa-hdf.fr", "uphf.fr"]);
  });

  it("tolerates a leading @ and mixed case, because someone will write it that way", () => {
    process.env[KEY] = "@INSA-HDF.FR,@Etu.Uphf.FR";
    expect(schoolEmailDomains()).toEqual(["insa-hdf.fr", "etu.uphf.fr"]);
  });

  it("falls back rather than ending up with an empty list", () => {
    // A blank value is how .env.example documents an optional setting, so it is
    // exactly what gets copied. An empty domain list would mean "no address is
    // ever a school address", silently disabling verification for everyone.
    process.env[KEY] = "   ";
    expect(schoolEmailDomains()).toEqual(["insa-hdf.fr"]);
  });
});

describe("isSchoolEmail", () => {
  it("accepts an address on a configured domain", () => {
    expect(isSchoolEmail("jean.dupont@insa-hdf.fr")).toBe(true);
  });

  it("is case-insensitive on both halves", () => {
    expect(isSchoolEmail("Jean.DUPONT@INSA-HDF.fr")).toBe(true);
  });

  it("rejects a personal address", () => {
    expect(isSchoolEmail("jean.dupont@gmail.com")).toBe(false);
  });

  it("rejects a LOOKALIKE domain, which is the whole reason this is not endsWith", () => {
    // `endsWith("insa-hdf.fr")` accepts every one of these, and all three are
    // domains an attacker can simply register. A false positive here does not
    // just misfile an address: it puts an unproven value into `school_email`,
    // which is a matching key.
    expect(isSchoolEmail("attaquant@evil-insa-hdf.fr")).toBe(false);
    expect(isSchoolEmail("attaquant@insa-hdf.fr.evil.com")).toBe(false);
    expect(isSchoolEmail("attaquant@notinsa-hdf.fr")).toBe(false);
  });

  it("rejects a subdomain that was not configured", () => {
    expect(isSchoolEmail("jean@mail.insa-hdf.fr")).toBe(false);
  });

  it("handles an address containing more than one @", () => {
    // The domain is what follows the LAST @, which is what a mail server does.
    expect(isSchoolEmail('"weird@local"@insa-hdf.fr')).toBe(true);
  });

  it("rejects malformed input rather than throwing", () => {
    expect(isSchoolEmail("")).toBe(false);
    expect(isSchoolEmail(null)).toBe(false);
    expect(isSchoolEmail(undefined)).toBe(false);
    expect(isSchoolEmail("no-at-sign")).toBe(false);
    expect(isSchoolEmail("@insa-hdf.fr")).toBe(false);
    expect(isSchoolEmail("trailing@")).toBe(false);
  });

  it("follows the configured list when UPHF is added", () => {
    process.env[KEY] = "insa-hdf.fr,uphf.fr";
    expect(isSchoolEmail("jean.dupont@uphf.fr")).toBe(true);
  });
});
