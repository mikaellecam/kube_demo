import "reflect-metadata";
import { describe, expect, it } from "vitest";
import { plainToInstance } from "class-transformer";
import { validateSync } from "class-validator";
import { AcDetailPayloadDto, AcProfilePayloadDto } from "./app-submission.dto";

const UUID = "9f2c4a1e-0b3d-4c5f-8a7b-1e2d3c4f5a6b";

/** Property names that fail, validated as the global ValidationPipe does (main.ts). */
function failing<T extends object>(cls: new () => T, body: Record<string, unknown>): string[] {
  return validateSync(plainToInstance(cls, body), {
    whitelist: true,
    forbidNonWhitelisted: true,
  }).map((e) => e.property);
}

const link = (kind: string, url = "https://www.instagram.com/bde.insahdf") => ({ kind, url });

describe("AcProfilePayloadDto.links (GENERAL-193)", () => {
  it("is optional, so a dashboard that does not send it keeps working", () => {
    expect(failing(AcProfilePayloadDto, { shortDescription: "Club photo" })).toEqual([]);
  });

  it("accepts up to 5 https links of the known kinds", () => {
    const links = ["instagram", "site", "linkedin", "discord", "github"].map((k) => link(k));
    expect(failing(AcProfilePayloadDto, { links })).toEqual([]);
    expect(failing(AcProfilePayloadDto, { links: [link("autre", "https://club.fr/")] })).toEqual(
      [],
    );
  });

  it("refuses a sixth link", () => {
    expect(
      failing(AcProfilePayloadDto, { links: Array.from({ length: 6 }, () => link("site")) }),
    ).toEqual(["links"]);
  });

  it("refuses anything but an absolute https URL", () => {
    for (const url of [
      "http://club.fr",
      "club.fr",
      "//club.fr",
      "javascript:alert(1)",
      "ftp://club.fr",
      "https://instagram.com@evil.tld/",
    ]) {
      expect(failing(AcProfilePayloadDto, { links: [link("site", url)] }), url).toEqual(["links"]);
    }
  });

  it("refuses an unknown kind, a stray field and a non-object entry", () => {
    expect(failing(AcProfilePayloadDto, { links: [link("tiktok")] })).toEqual(["links"]);
    expect(failing(AcProfilePayloadDto, { links: [{ ...link("site"), label: "x" }] })).toEqual([
      "links",
    ]);
    expect(failing(AcProfilePayloadDto, { links: ["https://club.fr"] })).toEqual(["links"]);
  });
});

describe("AcDetailPayloadDto.coverUrl (GENERAL-193)", () => {
  it("takes only a path this API minted, like logoUrl", () => {
    const minted = `/api/application/ac-logos/${UUID}.webp`;
    expect(failing(AcDetailPayloadDto, { coverUrl: minted })).toEqual([]);
    expect(failing(AcDetailPayloadDto, {})).toEqual([]);
    expect(failing(AcDetailPayloadDto, { coverUrl: "" })).toEqual([]);
    expect(failing(AcDetailPayloadDto, { coverUrl: "https://evil.tld/cover.png" })).toEqual([
      "coverUrl",
    ]);
  });
});
