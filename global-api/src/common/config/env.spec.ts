import { afterEach, describe, expect, it } from "vitest";
import { envInt, envList, envOptional, envOr } from "./env";

const KEY = "BDE_TEST_ENV_VAR";
const saved = process.env[KEY];

afterEach(() => {
  if (saved === undefined) delete process.env[KEY];
  else process.env[KEY] = saved;
});

function set(value: string | undefined) {
  if (value === undefined) delete process.env[KEY];
  else process.env[KEY] = value;
}

/**
 * The case that took the API down.
 *
 * `.env.example` documents optional settings as `NAME=`, so that is how people
 * copy them — which yields "" , not undefined. `??` does not fall back on "",
 * so `AUTH_IP_HEADER=` produced `ipAddressHeaders: [""]` and better-auth's
 * `headers.get("")` threw, crash-looping the process on every sign-in.
 */
describe("blank is unset", () => {
  it.each(["", " ", "\t", "\n  "])("envOr falls back for %j", (blank) => {
    set(blank);
    expect(envOr(KEY, "fallback")).toBe("fallback");
  });

  it.each(["", "   "])("envOptional returns undefined for %j", (blank) => {
    set(blank);
    expect(envOptional(KEY)).toBeUndefined();
  });

  it.each(["", "  ", ",", " , , "])("envList falls back for %j", (blank) => {
    set(blank);
    expect(envList(KEY, ["a"])).toEqual(["a"]);
  });

  it.each(["", "   ", "not-a-number"])("envInt falls back for %j", (blank) => {
    set(blank);
    expect(envInt(KEY, 7)).toBe(7);
  });

  it("is also unset when the variable is absent entirely", () => {
    set(undefined);
    expect(envOr(KEY, "fallback")).toBe("fallback");
    expect(envList(KEY, ["a"])).toEqual(["a"]);
    expect(envInt(KEY, 7)).toBe(7);
  });
});

describe("real values are respected", () => {
  it("returns the value, trimmed", () => {
    set("  x-real-ip  ");
    expect(envOr(KEY, "fallback")).toBe("x-real-ip");
  });

  it("splits a list and drops blank entries", () => {
    set("bdi, bdi-staging ,, bdi-dev,");
    expect(envList(KEY, ["fallback"])).toEqual(["bdi", "bdi-staging", "bdi-dev"]);
  });

  it("parses an integer, including 0", () => {
    set("0");
    expect(envInt(KEY, 1)).toBe(0);
    set("2");
    expect(envInt(KEY, 1)).toBe(2);
  });

  // `Number("")` is 0, which is why envInt cannot simply use Number().
  it("does not read blank as 0", () => {
    set("");
    expect(envInt(KEY, 1)).toBe(1);
  });
});
