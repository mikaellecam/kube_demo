import { describe, expect, it } from "vitest";
import { plainToInstance } from "class-transformer";
import { validateSync } from "class-validator";
import { ChartQueryDto } from "./ac-structure.dto";

/**
 * `MyOrgRosterStructureController.chart` is the one handler binding both a whole
 * DTO and a raw `@Query("orgId")`. `main.ts` validates with
 * `forbidNonWhitelisted`, so an undeclared param 400s the request before the
 * handler runs: BDE staff opening a club's organigramme got an endless skeleton.
 */
describe("ChartQueryDto", () => {
  const validate = (query: Record<string, unknown>) =>
    validateSync(plainToInstance(ChartQueryDto, query), {
      whitelist: true,
      forbidNonWhitelisted: true,
    });

  it("accepts the orgId the chart controller reads separately", () => {
    expect(validate({ orgId: "0d1b4c3e-7a41-4e2f-9b8a-1c2d3e4f5a6b" })).toHaveLength(0);
  });

  it("still accepts an A&C's own call, with neither param", () => {
    expect(validate({})).toHaveLength(0);
  });

  it("rejects an unknown param, which is what makes the above load-bearing", () => {
    expect(validate({ nope: "1" })).not.toHaveLength(0);
  });
});
