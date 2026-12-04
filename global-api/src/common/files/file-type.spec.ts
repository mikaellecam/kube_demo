import { describe, expect, it } from "vitest";
import { BadRequestException } from "@nestjs/common";
import { resolveUploadType, sniffMimeType } from "./file-type";

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01]);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
const GIF = Buffer.from("GIF89a\x00\x00", "latin1");
const WEBP = Buffer.concat([
  Buffer.from("RIFF", "latin1"),
  Buffer.from([0x24, 0x00, 0x00, 0x00]),
  Buffer.from("WEBP", "latin1"),
]);
const PDF = Buffer.from("%PDF-1.7\n%…", "latin1");
const HTML = Buffer.from("<html><script>alert(document.cookie)</script></html>", "latin1");
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script/></svg>', "latin1");
const zip = (...entries: string[]) => Buffer.from(`PK\x03\x04${entries.join("")}`, "latin1");
const DOCX = zip("[Content_Types].xml", "word/document.xml");
const DOCM = zip("word/document.xml", "word/vbaProject.bin");
const XLSX = zip("xl/workbook.xml");
const XLSM = zip("xl/workbook.xml", "xl/vbaProject.bin");

describe("sniffMimeType", () => {
  it.each([
    [PNG, "image/png"],
    [JPEG, "image/jpeg"],
    [GIF, "image/gif"],
    [WEBP, "image/webp"],
    [PDF, "application/pdf"],
  ])("identifies %#", (buf, expected) => {
    expect(sniffMimeType(buf)).toBe(expected);
  });

  it.each([
    ["html", HTML],
    ["svg", SVG],
    ["empty", Buffer.alloc(0)],
    ["truncated png magic", Buffer.from([0x89, 0x50])],
    ["RIFF that is not WEBP (e.g. wav)", Buffer.from("RIFF\x00\x00\x00\x00WAVE", "latin1")],
  ])("returns null for %s", (_label, buf) => {
    expect(sniffMimeType(buf)).toBeNull();
  });
});

describe("resolveUploadType", () => {
  // The whole point: the client's declared Content-Type is never consulted.
  it("rejects HTML even when the client claims it is a PNG", () => {
    expect(() => resolveUploadType(HTML, "image")).toThrow(BadRequestException);
    expect(() => resolveUploadType(HTML, "document")).toThrow(BadRequestException);
  });

  it("rejects SVG — it is an XSS vector, not a safe raster image", () => {
    expect(() => resolveUploadType(SVG, "image")).toThrow(BadRequestException);
  });

  it("accepts real images for the image kind and returns a canonical extension", () => {
    expect(resolveUploadType(PNG, "image")).toEqual({ mimeType: "image/png", extension: ".png" });
    expect(resolveUploadType(JPEG, "image")).toEqual({ mimeType: "image/jpeg", extension: ".jpg" });
    expect(resolveUploadType(WEBP, "image")).toEqual({
      mimeType: "image/webp",
      extension: ".webp",
    });
  });

  it("allows PDF only for the document kind", () => {
    expect(resolveUploadType(PDF, "document")).toEqual({
      mimeType: "application/pdf",
      extension: ".pdf",
    });
    expect(() => resolveUploadType(PDF, "image")).toThrow(BadRequestException);
  });

  it("accepts images for the document kind too (photographed receipts)", () => {
    expect(resolveUploadType(JPEG, "document").mimeType).toBe("image/jpeg");
  });

  it("allows a Word document only for the docx kind, and nothing else there", () => {
    expect(resolveUploadType(DOCX, "docx")).toEqual({
      mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      extension: ".docx",
    });
    expect(() => resolveUploadType(DOCX, "document")).toThrow(BadRequestException);
    expect(() => resolveUploadType(PDF, "docx")).toThrow(BadRequestException);
  });

  it("refuses a macro-enabled document and a non-Word ZIP as docx", () => {
    expect(() => resolveUploadType(DOCM, "docx")).toThrow(BadRequestException);
    expect(() => resolveUploadType(XLSX, "docx")).toThrow(BadRequestException);
  });
});

describe("event project documents (GENERAL-165)", () => {
  it("take PDF, images, Word and Excel", () => {
    expect(resolveUploadType(PDF, "project-document").extension).toBe(".pdf");
    expect(resolveUploadType(DOCX, "project-document").extension).toBe(".docx");
    expect(resolveUploadType(XLSX, "project-document")).toEqual({
      mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      extension: ".xlsx",
    });
  });

  it("refuse macro-enabled Word and Excel files", () => {
    expect(() => resolveUploadType(DOCM, "project-document")).toThrow(BadRequestException);
    expect(() => resolveUploadType(XLSM, "project-document")).toThrow(BadRequestException);
  });

  it("do not open Excel to the other kinds", () => {
    expect(() => resolveUploadType(XLSX, "document")).toThrow(BadRequestException);
    expect(() => resolveUploadType(XLSX, "docx")).toThrow(BadRequestException);
  });
});
