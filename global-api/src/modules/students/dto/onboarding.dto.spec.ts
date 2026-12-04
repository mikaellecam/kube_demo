import { describe, expect, it } from "vitest";
import { plainToInstance } from "class-transformer";
import { validateSync } from "class-validator";
import {
  CompleteOnboardingDto,
  PHONE_INVALID_MESSAGE,
  PHONE_REQUIRED_MESSAGE,
  UpdateMyProfileDto,
} from "./onboarding.dto";

const FILIERE = "0d1b4c3e-7a41-4e2f-9b8a-1c2d3e4f5a6b";
const BASE = { promotion: "3A", birthDate: "2004-05-06", phone: "06 12 34 56 78" };

function errorsOn<T extends object>(cls: new () => T, body: Record<string, unknown>) {
  return Object.fromEntries(
    validateSync(plainToInstance(cls, body)).map((e) => [
      e.property,
      Object.values(e.constraints ?? {}),
    ]),
  );
}

describe("CompleteOnboardingDto (GENERAL-153)", () => {
  it("requires a filière for 3A, 4A and 5A only", () => {
    for (const promotion of ["3A", "4A", "5A"]) {
      expect(errorsOn(CompleteOnboardingDto, { ...BASE, promotion })).toHaveProperty("filiereId");
    }
    for (const promotion of ["1A", "2A", "6A+"]) {
      expect(errorsOn(CompleteOnboardingDto, { ...BASE, promotion })).toEqual({});
    }
    expect(errorsOn(CompleteOnboardingDto, { ...BASE, filiereId: FILIERE })).toEqual({});
  });

  it("still accepts a filière from a 1A, which older mobile builds always send", () => {
    expect(
      errorsOn(CompleteOnboardingDto, { ...BASE, promotion: "1A", filiereId: FILIERE }),
    ).toEqual({});
  });

  it("requires a readable phone, French or international (GENERAL-160)", () => {
    const body = { ...BASE, promotion: "1A" };
    expect(errorsOn(CompleteOnboardingDto, { ...body, phone: undefined }).phone).toContain(
      PHONE_REQUIRED_MESSAGE,
    );
    expect(errorsOn(CompleteOnboardingDto, { ...body, phone: 612 }).phone).toContain(
      PHONE_REQUIRED_MESSAGE,
    );
    expect(errorsOn(CompleteOnboardingDto, { ...body, phone: "0612" }).phone).toContain(
      PHONE_INVALID_MESSAGE,
    );
    for (const phone of ["0612345678", "+33 6 12 34 56 78", "+32 470 12 34 56", "612345678"]) {
      expect(errorsOn(CompleteOnboardingDto, { ...body, phone })).toEqual({});
    }
  });
});

describe("UpdateMyProfileDto phone", () => {
  it("cannot be cleared with an empty string, and may be omitted", () => {
    expect(errorsOn(UpdateMyProfileDto, { phone: "" })).toHaveProperty("phone");
    expect(errorsOn(UpdateMyProfileDto, {})).toEqual({});
  });
});
