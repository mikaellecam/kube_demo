import "reflect-metadata";
import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { plainToInstance } from "class-transformer";
import { IsOptional, validateSync } from "class-validator";
import {
  IsUploadedMediaPath,
  IsUploadedMediaPathEach,
  isUploadedMediaPath,
} from "./uploaded-media-path.validator";
import { DOCUMENT_UPLOAD_LIMITS, IMAGE_UPLOAD_LIMITS, uploadLimits } from "./upload-limits";

const UUID = "9f2c4a1e-0b3d-4c5f-8a7b-1e2d3c4f5a6b";

describe("uploaded media path validation", () => {
  it("accepts the shapes the upload endpoints actually mint", () => {
    expect(isUploadedMediaPath(`/api/events/images/${UUID}.webp`)).toBe(true);
    expect(isUploadedMediaPath(`/api/application/ac-logos/${UUID}.png`)).toBe(true);
    expect(isUploadedMediaPath(`/api/carte/places/images/${UUID}.jpg`)).toBe(true);
    expect(isUploadedMediaPath(`/api/feed/images/${UUID}.gif`)).toBe(true);
    expect(isUploadedMediaPath(`/api/feed/images/${UUID}.jpeg`)).toBe(true);
  });

  /**
   * The whole point: an approved fiche must not be able to point at bytes we do
   * not control, because the approval would then be of a promise rather than an
   * image, and every render would leak the viewer's IP to a third party.
   */
  it("rejects external URLs", () => {
    expect(isUploadedMediaPath("https://evil.tld/logo.png")).toBe(false);
    expect(isUploadedMediaPath("http://evil.tld/logo.png")).toBe(false);
    expect(isUploadedMediaPath(`https://evil.tld/api/events/images/${UUID}.png`)).toBe(false);
  });

  it("rejects protocol-relative and scheme-bearing values", () => {
    expect(isUploadedMediaPath(`//evil.tld/api/events/images/${UUID}.png`)).toBe(false);
    expect(isUploadedMediaPath("javascript:alert(1)")).toBe(false);
    expect(isUploadedMediaPath(`data:image/png;base64,AAAA`)).toBe(false);
  });

  it("rejects traversal and non-uuid filenames", () => {
    expect(isUploadedMediaPath("/api/events/images/../../etc/passwd")).toBe(false);
    expect(isUploadedMediaPath("/api/events/images/logo.png")).toBe(false);
    expect(isUploadedMediaPath(`/api/events/images/${UUID}.svg`)).toBe(false);
    expect(isUploadedMediaPath(`/api/events/images/${UUID}.html`)).toBe(false);
  });

  it("rejects paths outside /api", () => {
    expect(isUploadedMediaPath(`/uploads/${UUID}.png`)).toBe(false);
    expect(isUploadedMediaPath(`api/events/images/${UUID}.png`)).toBe(false);
  });
});

class MediaDto {
  @IsOptional()
  @IsUploadedMediaPath()
  coverImageUrl?: string | null;

  @IsOptional()
  @IsUploadedMediaPathEach()
  images?: string[];
}

// esbuild emits no decorator metadata; `nest build` does, and implicit conversion
// reads it. Stamped so the spec runs the same conversion production does: were it
// applied after the "" -> null transform, String(null) would arrive as "null".
Reflect.defineMetadata("design:type", String, MediaDto.prototype, "coverImageUrl");

/** What the global ValidationPipe does with a body (main.ts: transform + implicit conversion). */
const throughThePipe = (plain: object) => {
  const dto = plainToInstance(MediaDto, plain, { enableImplicitConversion: true });
  return { dto, errors: validateSync(dto) };
};

describe("uploaded media path DTO decorators", () => {
  /** GENERAL-124: the dashboard's event form sends "" for an event with no cover. */
  it('reads "" as a cleared image and stores null, not ""', () => {
    const { dto, errors } = throughThePipe({ coverImageUrl: "" });
    expect(errors).toEqual([]);
    expect(dto.coverImageUrl).toBeNull();
  });

  it("still refuses anything non-empty that this API did not mint", () => {
    expect(throughThePipe({ coverImageUrl: "https://evil.tld/logo.png" }).errors).toHaveLength(1);
    expect(throughThePipe({ coverImageUrl: " " }).errors).toHaveLength(1);
  });

  it("passes a minted path through unchanged", () => {
    const path = `/api/events/images/${UUID}.webp`;
    const { dto, errors } = throughThePipe({ coverImageUrl: path });
    expect(errors).toEqual([]);
    expect(dto.coverImageUrl).toBe(path);
  });

  /** An empty carousel is `[]`; an empty entry inside one is a broken slide. */
  it("keeps the each variant strict about empty entries", () => {
    expect(throughThePipe({ images: [""] }).errors).toHaveLength(1);
    expect(throughThePipe({ images: [] }).errors).toEqual([]);
  });
});

describe("multer limits close every dimension", () => {
  /**
   * Each site set only `fileSize`, leaving busboy's defaults for the rest:
   * fields Infinity, parts Infinity, fieldSize 1 MB. Storage is memoryStorage(),
   * so non-file parts were buffered into req.body with no aggregate cap.
   */
  it("bounds non-file parts, not just file size", () => {
    const limits = uploadLimits({ fileSize: 1024, files: 2 });
    expect(limits.fields).toBeLessThan(Number.POSITIVE_INFINITY);
    expect(limits.parts).toBeLessThan(Number.POSITIVE_INFINITY);
    expect(limits.fieldSize).toBeLessThan(1024 * 1024);
    expect(limits.fieldNameSize).toBeGreaterThan(0);
  });

  it("leaves room for the DTO's own fields alongside the files", () => {
    expect(DOCUMENT_UPLOAD_LIMITS.parts).toBeGreaterThan(DOCUMENT_UPLOAD_LIMITS.files);
    expect(IMAGE_UPLOAD_LIMITS.parts).toBeGreaterThan(IMAGE_UPLOAD_LIMITS.files);
  });

  it("keeps the documented per-file sizes", () => {
    expect(IMAGE_UPLOAD_LIMITS.fileSize).toBe(2 * 1024 * 1024);
    expect(IMAGE_UPLOAD_LIMITS.files).toBe(1);
    expect(DOCUMENT_UPLOAD_LIMITS.fileSize).toBe(5 * 1024 * 1024);
    expect(DOCUMENT_UPLOAD_LIMITS.files).toBe(5);
  });

  /** A hand-written `limits: { fileSize: ... }` would reintroduce the gap. */
  it("no upload route sets limits inline any more", () => {
    const controllerSources = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
        entry.isDirectory()
          ? controllerSources(join(dir, entry.name))
          : entry.name.endsWith(".controller.ts")
            ? [readFileSync(join(dir, entry.name), "utf8")]
            : [],
      );

    const sources = controllerSources(join(__dirname, "../.."));
    expect(sources.length).toBeGreaterThan(50); // sanity: the walk found controllers
    for (const content of sources) {
      expect(content).not.toMatch(/limits:\s*\{\s*fileSize/);
    }
  });
});
