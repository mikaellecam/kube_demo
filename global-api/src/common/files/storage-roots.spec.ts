import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { IMAGE_BUCKETS, TREASURY_BUCKETS, classify, resolveStorageRoots } from "./storage-roots";

/**
 * The bucket lists decide which Docker volume a file lands on, and therefore
 * whether it is backed up every fifteen minutes and kept ten years or nightly
 * and kept ninety days. Nothing at runtime reports a wrong answer: the file is
 * written, served and quietly protected by the wrong policy.
 *
 * So the lists are pinned against the actual call sites. A new upload surface
 * fails `tsc` first (the `Bucket` union), and fails here second if somebody
 * widens the type without classifying the bucket.
 */
const SRC = join(__dirname, "../..");

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) sourceFiles(full, out);
    else if (entry.endsWith(".ts") && !entry.endsWith(".spec.ts")) out.push(full);
  }
  return out;
}

/** Bucket literals as passed at every call site, template literals included. */
function bucketsInUse(): string[] {
  const calls =
    /\.(?:saveFile|copyFile|resolveInBucket|openBucketStream)\(\s*(?:"([^"]+)"|`([^`]+)`)/g;
  const found = new Set<string>();
  for (const file of sourceFiles(SRC)) {
    const text = readFileSync(file, "utf8");
    for (const match of text.matchAll(calls)) {
      const literal = match[1] ?? match[2] ?? "";
      const leading = literal.split("/")[0];
      if (leading) found.add(leading);
    }
  }
  return [...found].sort();
}

describe("bucket classification", () => {
  /**
   * Nine, not twelve: `odr`, `statements` and `mandate` are written by
   * PdfService through `path.join` rather than `saveFile`, and are pinned
   * instead by typing each of its `bucket` locals as `TreasuryBucket`.
   */
  it("finds the call sites at all (guards against a silently broken scan)", () => {
    const used = bucketsInUse();
    expect(used.length).toBeGreaterThanOrEqual(9);
    expect(used).toEqual(expect.arrayContaining(["ndf", "feed", "events"]));
  });

  it("classifies every bucket actually used in the codebase", () => {
    const unclassified = bucketsInUse().filter((bucket) => classify(bucket) === undefined);
    expect(unclassified).toEqual([]);
  });

  it("keeps the two lists disjoint", () => {
    const overlap = TREASURY_BUCKETS.filter((bucket) =>
      (IMAGE_BUCKETS as readonly string[]).includes(bucket),
    );
    expect(overlap).toEqual([]);
  });

  it.each(TREASURY_BUCKETS)("routes %s to the treasury root", (bucket) => {
    expect(classify(bucket)).toBe("treasury");
    expect(classify(`${bucket}/some-id/file.pdf`)).toBe("treasury");
  });

  it.each(IMAGE_BUCKETS)("routes %s to the uploads root", (bucket) => {
    expect(classify(bucket)).toBe("uploads");
  });

  it.each([
    ["nope", "unknown bucket"],
    ["", "empty"],
    ["..", "parent"],
    ["../odr", "traversal prefix"],
    ["Odr", "wrong case"],
  ])("refuses to classify %j — %s", (input) => {
    expect(classify(input)).toBeUndefined();
  });

  it("treats a backslash as a separator, so it cannot be smuggled into a bucket name", () => {
    // A backslash is an ordinary filename character on Linux, so `odr\x` is one
    // file. Splitting on it anyway is the conservative reading: the leading
    // segment is `odr`, which routes to treasury and stays contained there.
    expect(classify("odr\\x")).toBe("treasury");
    expect(classify("feed\\..\\odr")).toBe("uploads");
  });

  it("classifies from the FIRST segment, so a normalising path is not trusted", () => {
    // `feed/../odr/x.pdf` reads as an uploads path here. FilesService.resolvePath
    // re-classifies after normalisation, which is what actually rejects it.
    expect(classify("feed/../odr/x.pdf")).toBe("uploads");
  });
});

describe("resolveStorageRoots", () => {
  function withEnv(env: Record<string, string | undefined>, run: () => void) {
    const previous = { ...process.env };
    try {
      for (const [key, value] of Object.entries(env)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      run();
    } finally {
      process.env = previous;
    }
  }

  it("refuses to boot in production without TREASURY_DIR", () => {
    withEnv(
      { NODE_ENV: "production", UPLOAD_DIR: "/data/uploads", TREASURY_DIR: undefined },
      () => {
        expect(() => resolveStorageRoots()).toThrow(/TREASURY_DIR is required/);
      },
    );
  });

  it("treats a blank TREASURY_DIR as unset, the way an env_file writes it", () => {
    withEnv({ NODE_ENV: "production", UPLOAD_DIR: "/data/uploads", TREASURY_DIR: "  " }, () => {
      expect(() => resolveStorageRoots()).toThrow(/TREASURY_DIR is required/);
    });
  });

  it("resolves both roots when configured", () => {
    withEnv(
      { NODE_ENV: "production", UPLOAD_DIR: "/data/uploads", TREASURY_DIR: "/data/treasury" },
      () => {
        expect(resolveStorageRoots()).toEqual({
          uploads: "/data/uploads",
          treasury: "/data/treasury",
        });
      },
    );
  });

  it("falls back outside production so local dev still exercises two roots", () => {
    withEnv({ NODE_ENV: "development", UPLOAD_DIR: undefined, TREASURY_DIR: undefined }, () => {
      const roots = resolveStorageRoots();
      expect(roots.uploads).not.toBe(roots.treasury);
    });
  });
});
