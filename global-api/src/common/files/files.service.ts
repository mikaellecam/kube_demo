import { Injectable, Logger, NotFoundException } from "@nestjs/common";
import {
  promises as fs,
  constants as fsConstants,
  createReadStream,
  type ReadStream,
} from "node:fs";
import * as path from "node:path";
import { randomUUID } from "node:crypto";
import { resolveUploadType, type UploadKind } from "./file-type";
import { classify, resolveStorageRoots, type Bucket, type StorageRoots } from "./storage-roots";

/**
 * A single on-disk filename as `saveFile` generates it: `<uuid><ext>`. Anchored,
 * separator-free and no leading dot, so it can never denote a parent directory.
 */
const SAFE_FILENAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

export interface StoredFile {
  filename: string; // generated unique filename on disk
  originalName: string;
  mimeType: string;
  size: number;
  /** Path relative to the bucket's storage root — safe to store in DB. */
  relativePath: string;
}

@Injectable()
export class FilesService {
  private readonly logger = new Logger(FilesService.name);
  private readonly roots: StorageRoots;

  constructor() {
    this.roots = resolveStorageRoots();
  }

  /**
   * The absolute root a bucket-relative path lives under.
   *
   * There is no single upload root any more: treasury documents and images are
   * on separate volumes, so the root is chosen from the leading path segment.
   * An unrecognised segment is a 404 rather than a default, because a default
   * would silently place a new bucket on the wrong backup schedule.
   */
  private rootFor(bucketOrPath: string): string {
    const storageClass = classify(bucketOrPath);
    if (!storageClass) throw new NotFoundException("File not found");
    return this.roots[storageClass];
  }

  /**
   * Persist a Multer file under a logical bucket (e.g. "ndf/<reportId>").
   * Returns metadata suitable for storing in DB.
   *
   * `kind` is REQUIRED so that adding an upload endpoint forces a decision about
   * what it accepts — a permissive default is how the next one silently becomes
   * an HTML-upload endpoint. The file is identified by its magic bytes and
   * rejected unless the kind allows it; both the stored `mimeType` and the
   * on-disk extension come from that sniff, never from the client. That is what
   * makes the downstream `Content-Type: <stored mimeType>` responses safe.
   *
   * `bucket` is likewise a typed union rather than a string, so a new upload
   * surface has to be classified as treasury or image before it will compile.
   */
  async saveFile(bucket: Bucket, file: Express.Multer.File, kind: UploadKind): Promise<StoredFile> {
    const { mimeType, extension } = resolveUploadType(file.buffer, kind);

    const safeBucket = bucket.replace(/[^a-zA-Z0-9/_-]/g, "");
    const dir = path.join(this.rootFor(safeBucket), safeBucket);
    await fs.mkdir(dir, { recursive: true });

    const filename = `${randomUUID()}${extension}`;
    const absolute = path.join(dir, filename);
    await fs.writeFile(absolute, file.buffer);

    return {
      filename,
      originalName: file.originalname,
      mimeType,
      size: file.size,
      relativePath: path.join(safeBucket, filename),
    };
  }

  /**
   * Duplicate an already-stored file into a bucket, under a fresh name.
   *
   * Exists for "carry this document into the next mandate", where one filing
   * becomes two independent records that must be able to diverge: replacing the
   * file on the new mandate's copy must not rewrite last year's. Sharing one
   * `file_path` between two rows would make that impossible to guarantee, and
   * would make either row's deletion a question about the other.
   *
   * The bytes are copied rather than linked for the same reason, and the cost is
   * acceptable: these are PDFs on an append-only tree that nothing ever deletes.
   *
   * The extension comes from the SOURCE path, which `saveFile` generated from a
   * magic-byte sniff, so it is already server-determined. The caller supplies
   * the display name and mime type from the database row rather than the disk,
   * because neither is recoverable from a `<uuid>.pdf` on disk.
   */
  async copyFile(
    bucket: Bucket,
    source: { relativePath: string; originalName: string; mimeType: string },
  ): Promise<StoredFile> {
    const absoluteSource = this.resolvePath(source.relativePath);

    const safeBucket = bucket.replace(/[^a-zA-Z0-9/_-]/g, "");
    const dir = path.join(this.rootFor(safeBucket), safeBucket);
    await fs.mkdir(dir, { recursive: true });

    const filename = `${randomUUID()}${path.extname(source.relativePath)}`;
    const absolute = path.join(dir, filename);
    // Fails rather than overwrites if the name somehow already exists. A UUID
    // collision is not the realistic case; a caller passing a crafted bucket is.
    await fs.copyFile(absoluteSource, absolute, fsConstants.COPYFILE_EXCL);

    const { size } = await fs.stat(absolute);

    return {
      filename,
      originalName: source.originalName,
      mimeType: source.mimeType,
      size,
      relativePath: path.join(safeBucket, filename),
    };
  }

  resolvePath(relativePath: string): string {
    const root = this.rootFor(relativePath);
    const absolute = path.resolve(root, relativePath);
    if (!absolute.startsWith(root + path.sep)) {
      // Reject path traversal attempts.
      throw new NotFoundException("File not found");
    }
    // The declared bucket must also survive normalisation. `feed/../odr/x.pdf`
    // is classified from its FIRST segment, so it selects the uploads root and
    // then resolves to `<uploads>/odr/x.pdf`: contained, yet naming a treasury
    // bucket. Re-classifying the normalised path is what closes that, rather
    // than relying on `<uploads>/odr` happening never to exist.
    if (classify(path.relative(root, absolute)) !== classify(relativePath)) {
      throw new NotFoundException("File not found");
    }
    return absolute;
  }

  /**
   * Resolve a REQUEST-SUPPLIED filename inside one fixed bucket.
   *
   * Use this — never `resolvePath` — whenever the filename comes from a route
   * param. `resolvePath` only guarantees the result stays inside the bucket's
   * own root, so `feed/../odr/ODR-0001.pdf` would still name a private bucket:
   * the prefix is escaped while the root is not. Express decodes `%2F` into a
   * real separator before the handler sees it, which made every public image
   * route a cross-bucket read of private uploads (ODR PDFs carry a
   * beneficiary's IBAN).
   *
   * Splitting the volumes narrowed that class of bug without removing it, which
   * is why both guards stay: the two roots are now different directories, but a
   * traversal within the uploads root is still a traversal.
   *
   * The filename must be a single path segment in the shape `saveFile` writes
   * (`<uuid><ext>`): the pattern admits no separator and no leading dot, so
   * `..`, `../x` and `%2F` are all rejected before touching the filesystem. The
   * containment assertion below is belt-and-braces for future callers.
   */
  resolveInBucket(bucket: Bucket, filename: string): string {
    if (!SAFE_FILENAME.test(filename)) {
      throw new NotFoundException("File not found");
    }
    const bucketRoot = path.resolve(this.rootFor(bucket), bucket) + path.sep;
    const absolute = path.resolve(bucketRoot, filename);
    if (!absolute.startsWith(bucketRoot)) {
      throw new NotFoundException("File not found");
    }
    return absolute;
  }

  async openStream(relativePath: string): Promise<ReadStream> {
    return this.streamFile(this.resolvePath(relativePath));
  }

  /**
   * Stream a file identified by a request-supplied filename within one bucket.
   * The bucket-safe counterpart of `openStream` — see `resolveInBucket`.
   */
  async openBucketStream(bucket: Bucket, filename: string): Promise<ReadStream> {
    return this.streamFile(this.resolveInBucket(bucket, filename));
  }

  private async streamFile(absolute: string): Promise<ReadStream> {
    try {
      await fs.access(absolute);
    } catch {
      throw new NotFoundException("File not found");
    }
    return createReadStream(absolute);
  }

  async deleteFile(relativePath: string): Promise<void> {
    try {
      await fs.unlink(this.resolvePath(relativePath));
    } catch (err) {
      this.logger.warn(`Failed to delete ${relativePath}: ${(err as Error).message}`);
    }
  }
}
