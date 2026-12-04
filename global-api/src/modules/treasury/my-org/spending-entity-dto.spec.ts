import { BadRequestException, ValidationPipe } from "@nestjs/common";
import { describe, expect, it } from "vitest";
import {
  CreateMyOrgSpendingEntityDto,
  UpdateMyOrgSpendingEntityDto,
} from "./dto/my-org-treasury.dto";

/**
 * The A&C "Nouvelle ligne" body, through the app's global pipe.
 *
 * It shipped bound to the BDE's `CreateSpendingEntityDto`, whose `parentOrgId`
 * is required, so every create died at validation with "parentOrgId must be a
 * UUID" — before `createLine` could put the session's org there. The rule the
 * route relies on is that the body carries no org at all.
 */
const pipe = new ValidationPipe({
  whitelist: true,
  forbidNonWhitelisted: true,
  transform: true,
  transformOptions: { enableImplicitConversion: true },
});

/** The field names live in the exception payload, not in `.message`. */
const rejectionFor = async (body: unknown, metatype: new () => object) => {
  try {
    await pipe.transform(body, { type: "body", metatype });
  } catch (err) {
    const res = (err as BadRequestException).getResponse();
    return JSON.stringify(res);
  }
  throw new Error("expected the pipe to reject this body");
};

describe("my-org spending entity body", () => {
  it("accepts what the dashboard actually sends", async () => {
    await expect(
      pipe.transform(
        { name: "Gala", kind: "AD_HOC" },
        {
          type: "body",
          metatype: CreateMyOrgSpendingEntityDto,
        },
      ),
    ).resolves.toEqual({ name: "Gala", kind: "AD_HOC" });
  });

  it("refuses an org in the body — it comes from the session", async () => {
    const res = await rejectionFor(
      { name: "Gala", kind: "AD_HOC", parentOrgId: "11111111-1111-1111-1111-111111111111" },
      CreateMyOrgSpendingEntityDto,
    );
    expect(res).toMatch(/parentOrgId/);
  });

  it("refuses a bdePoleId too, which only the UMBRELLA org may set", async () => {
    const res = await rejectionFor(
      { name: "Gala", kind: "AD_HOC", bdePoleId: "11111111-1111-1111-1111-111111111111" },
      CreateMyOrgSpendingEntityDto,
    );
    expect(res).toMatch(/bdePoleId/);
  });

  it("lets the rename send only a name", async () => {
    await expect(
      pipe.transform(
        { name: "Gala 2027" },
        {
          type: "body",
          metatype: UpdateMyOrgSpendingEntityDto,
        },
      ),
    ).resolves.toEqual({ name: "Gala 2027" });
  });
});
