import "reflect-metadata";
import { describe, expect, it } from "vitest";
import { plainToInstance } from "class-transformer";
import { validateSync } from "class-validator";
import { CreateNoteDto, UpdateNoteDto } from "./treasury-note.dto";

const UUID = "9f2c4a1e-0b3d-4c5f-8a7b-1e2d3c4f5a6b";

/** Property names that fail, validated as the global ValidationPipe does (main.ts). */
function failing<T extends object>(cls: new () => T, body: Record<string, unknown>): string[] {
  return validateSync(plainToInstance(cls, body), {
    whitelist: true,
    forbidNonWhitelisted: true,
  }).map((e) => e.property);
}

const note = (vaultUrl: unknown) => ({ columnId: UUID, title: "PayPal", vaultUrl });

describe("CreateNoteDto.vaultUrl (GENERAL-205)", () => {
  it("is optional, and null or empty clears it", () => {
    expect(failing(CreateNoteDto, { columnId: UUID, title: "PayPal" })).toEqual([]);
    expect(failing(CreateNoteDto, note(null))).toEqual([]);
    expect(failing(CreateNoteDto, note(""))).toEqual([]);
    expect(failing(UpdateNoteDto, { vaultUrl: null })).toEqual([]);
  });

  it("accepts a link to an item of the BDE vault", () => {
    for (const url of [
      "https://vault.sys.insahdf.fr/#/vault?itemId=fced56b3-d83c-4b01-8751-ae9301551da7",
      "https://vault.sys.insahdf.fr/#/organizations/9f2c4a1e/vault?itemId=fced56b3",
      "https://vault.sys.insahdf.fr/",
    ]) {
      expect(failing(CreateNoteDto, note(url))).toEqual([]);
    }
  });

  it("refuses any other host, scheme or a lookalike", () => {
    for (const url of [
      "javascript:alert(1)",
      "http://vault.sys.insahdf.fr/#/vault",
      "https://vault.sys.insahdf.fr.evil.com/",
      "https://vault.sys.insahdf.fr@evil.com/",
      "https://evil.com/?https://vault.sys.insahdf.fr/",
      "https://vault.sys.insahdf.fr/#/vault x",
      "https://vault.sys.insahdf.fr",
    ]) {
      expect(failing(CreateNoteDto, note(url))).toEqual(["vaultUrl"]);
    }
  });

  it("lets a note move to another column on update, but needs one on create", () => {
    expect(failing(UpdateNoteDto, { columnId: UUID, position: 1.5 })).toEqual([]);
    expect(failing(CreateNoteDto, { title: "PayPal" })).toEqual(["columnId"]);
  });
});
