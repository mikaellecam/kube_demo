import "reflect-metadata";
import { describe, expect, it } from "vitest";
import { plainToInstance } from "class-transformer";
import { BooleanQuery } from "./boolean-query";

class Query {
  @BooleanQuery()
  reconciled?: boolean;
}

/*
  Stamped by hand, and the test is worthless without it.

  `design:type` is what `enableImplicitConversion` reads to coerce a query
  string, and coercing "false" to a boolean is what inverted every `?flag=false`
  filter. vitest transpiles with esbuild, which emits no decorator metadata, so
  a spec that skipped this line would pass just as happily against the broken
  transform it is here to catch. `nest build` emits it, so this is what runs in
  production.
*/
Reflect.defineMetadata("design:type", Boolean, Query.prototype, "reconciled");

/** The global pipe's options, from main.ts. */
const AS_THE_PIPE_DOES = { enableImplicitConversion: true };

describe("BooleanQuery", () => {
  it.each([
    ["false", false],
    ["true", true],
    ["1", true],
    ["0", false],
  ])("reads ?reconciled=%s as %s", (raw, expected) => {
    expect(plainToInstance(Query, { reconciled: raw }, AS_THE_PIPE_DOES).reconciled).toBe(expected);
  });

  // undefined, not false: the services branch on `!== undefined` to tell "the
  // caller asked for unreconciled lines" from "the caller did not filter".
  it.each([[{}], [{ reconciled: "" }]])("leaves %o unfiltered", (plain) => {
    expect(plainToInstance(Query, plain, AS_THE_PIPE_DOES).reconciled).toBeUndefined();
  });
});
