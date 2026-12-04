import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { NotFoundException } from "@nestjs/common";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, type ReadStream } from "node:fs";
import { once } from "node:events";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { FilesService } from "./files.service";

/**
 * `createReadStream` opens the file asynchronously, and `destroy()` does not
 * cancel that open. Destroying straight away left it pending, so on a slow CI
 * runner it ran after `afterAll` had deleted the temp dir and surfaced as an
 * uncaught ENOENT that failed the whole run. Waiting for `open` also makes the
 * test prove the file is readable, and an open error now fails THIS test.
 */
async function openThenClose(stream: ReadStream): Promise<void> {
  await once(stream, "open");
  stream.destroy();
}

/**
 * Security regression tests for bucket-scoped file serving, and for the split
 * of treasury documents onto their own volume.
 *
 * The public image routes take the filename straight off the URL, and Express
 * decodes `%2F` into a real separator before the handler runs. Serving those
 * through `resolvePath` let `feed/../odr/ODR-0001.pdf` escape the bucket while
 * still resolving under the root — an unauthenticated read of private uploads,
 * including ODR PDFs that carry a beneficiary's IBAN.
 *
 * Splitting treasury onto a second root narrowed that class of bug but did not
 * remove it, so both guards are pinned here: the leading segment now selects a
 * root, and the normalised path must still classify to the same one.
 */
describe("FilesService", () => {
  let uploads: string;
  let treasury: string;
  let svc: FilesService;
  const prevUploadDir = process.env.UPLOAD_DIR;
  const prevTreasuryDir = process.env.TREASURY_DIR;

  beforeAll(() => {
    uploads = mkdtempSync(path.join(tmpdir(), "bde-uploads-"));
    treasury = mkdtempSync(path.join(tmpdir(), "bde-treasury-"));
    mkdirSync(path.join(uploads, "feed"), { recursive: true });
    mkdirSync(path.join(treasury, "odr"), { recursive: true });
    writeFileSync(path.join(uploads, "feed", "cover.png"), "png");
    writeFileSync(path.join(treasury, "odr", "ODR-0001.pdf"), "SECRET IBAN");
    process.env.UPLOAD_DIR = uploads;
    process.env.TREASURY_DIR = treasury;
    svc = new FilesService();
  });

  afterAll(() => {
    if (prevUploadDir === undefined) delete process.env.UPLOAD_DIR;
    else process.env.UPLOAD_DIR = prevUploadDir;
    if (prevTreasuryDir === undefined) delete process.env.TREASURY_DIR;
    else process.env.TREASURY_DIR = prevTreasuryDir;
    rmSync(uploads, { recursive: true, force: true });
    rmSync(treasury, { recursive: true, force: true });
  });

  describe("resolveInBucket / openBucketStream", () => {
    it("resolves a legitimate filename inside its bucket", () => {
      expect(svc.resolveInBucket("feed", "cover.png")).toBe(
        path.join(uploads, "feed", "cover.png"),
      );
    });

    // Each of these is what a route param actually holds AFTER Express has
    // decoded it — `..%2Fodr%2FODR-0001.pdf` arrives as `../odr/ODR-0001.pdf`.
    it.each([
      ["../odr/ODR-0001.pdf", "cross-bucket traversal (the reported exploit)"],
      ["..\\odr\\ODR-0001.pdf", "windows-style separator"],
      ["../../etc/passwd", "escape out of the storage root"],
      ["/etc/passwd", "absolute path"],
      ["..", "bare parent"],
      [".", "bare current"],
      [".hidden", "leading dot"],
      ["sub/cover.png", "nested segment"],
      ["", "empty filename"],
    ])("rejects %j — %s", (filename) => {
      expect(() => svc.resolveInBucket("feed", filename)).toThrow(NotFoundException);
    });

    it("openBucketStream refuses to open a file outside the bucket", async () => {
      await expect(svc.openBucketStream("feed", "../odr/ODR-0001.pdf")).rejects.toThrow(
        NotFoundException,
      );
    });

    it("openBucketStream still serves a real file in the bucket", async () => {
      await openThenClose(await svc.openBucketStream("feed", "cover.png"));
    });

    it("openBucketStream 404s a missing file rather than leaking the path", async () => {
      await expect(svc.openBucketStream("feed", "nope.png")).rejects.toThrow(NotFoundException);
    });
  });

  describe("two storage roots", () => {
    it("routes a treasury bucket to the treasury root", () => {
      expect(svc.resolvePath("odr/ODR-0001.pdf")).toBe(path.join(treasury, "odr", "ODR-0001.pdf"));
    });

    it("routes an image bucket to the uploads root", () => {
      expect(svc.resolvePath("feed/cover.png")).toBe(path.join(uploads, "feed", "cover.png"));
    });

    it("routes a per-entity subdirectory by its leading segment", () => {
      expect(svc.resolvePath("ndf/abc/def.pdf")).toBe(path.join(treasury, "ndf", "abc", "def.pdf"));
    });

    it("streams a treasury document from the treasury root", async () => {
      await openThenClose(await svc.openStream("odr/ODR-0001.pdf"));
    });

    /**
     * The leading segment picks the root, so this one stays inside the uploads
     * root and passes containment. It is rejected because the NORMALISED path
     * names a treasury bucket, not because `<uploads>/odr` happens not to exist.
     */
    it("rejects a path that normalises into the other root's bucket", () => {
      expect(() => svc.resolvePath("feed/../odr/ODR-0001.pdf")).toThrow(NotFoundException);
    });

    it.each([
      ["../../etc/passwd", "escape above the root"],
      ["nope/file.pdf", "unknown bucket"],
      ["", "empty path"],
      ["/etc/passwd", "absolute path"],
    ])("resolvePath rejects %j — %s", (relativePath) => {
      expect(() => svc.resolvePath(relativePath)).toThrow(NotFoundException);
    });

    it("does not serve a treasury document from the uploads root", async () => {
      // The same relative path under the wrong root must not resolve. Written
      // into uploads/ to prove the rejection is not just a missing file.
      mkdirSync(path.join(uploads, "odr"), { recursive: true });
      writeFileSync(path.join(uploads, "odr", "planted.pdf"), "planted");
      expect(svc.resolvePath("odr/planted.pdf")).toBe(path.join(treasury, "odr", "planted.pdf"));
      await expect(svc.openStream("odr/planted.pdf")).rejects.toThrow(NotFoundException);
    });
  });
});
