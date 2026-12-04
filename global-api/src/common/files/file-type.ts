import { BadRequestException } from "@nestjs/common";

/**
 * What a given upload slot is allowed to hold.
 * - `image`    — cover images, logos, avatars, map markers.
 * - `document` — justificatifs: the image types plus PDF.
 * - `docx`     — the editable Word copy of a blank charter, and nothing else.
 * - `project-document` — an event project's files (GENERAL-165): the document
 *   types plus Word and Excel, since contracts, quotes and budgets arrive that way.
 */
export type UploadKind = "image" | "document" | "docx" | "project-document";

/** Server-determined content types. Never a client-supplied string. */
export const IMAGE_MIME_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"] as const;
export const DOCUMENT_MIME_TYPES = [...IMAGE_MIME_TYPES, "application/pdf"] as const;
export const DOCX_MIME_TYPE =
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document" as const;

export const XLSX_MIME_TYPE =
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" as const;

export type SniffedMimeType =
  | (typeof DOCUMENT_MIME_TYPES)[number]
  | typeof DOCX_MIME_TYPE
  | typeof XLSX_MIME_TYPE;

/** Canonical extension per type — the on-disk name is derived from the sniffed
 * content, never from the client's `originalname`. */
const EXTENSION_BY_MIME: Record<SniffedMimeType, string> = {
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/webp": ".webp",
  "image/gif": ".gif",
  "application/pdf": ".pdf",
  [DOCX_MIME_TYPE]: ".docx",
  [XLSX_MIME_TYPE]: ".xlsx",
};

const ALLOWED_BY_KIND: Record<UploadKind, readonly string[]> = {
  image: IMAGE_MIME_TYPES,
  document: DOCUMENT_MIME_TYPES,
  docx: [DOCX_MIME_TYPE],
  "project-document": [...DOCUMENT_MIME_TYPES, DOCX_MIME_TYPE, XLSX_MIME_TYPE],
};

const REJECTION_BY_KIND: Record<UploadKind, string> = {
  image: "Format non supporté. Images acceptées : PNG, JPEG, WEBP, GIF.",
  document: "Format non supporté. Fichiers acceptés : PDF, PNG, JPEG, WEBP, GIF.",
  docx: "Format non supporté. Fichier accepté : .docx sans macros.",
  "project-document":
    "Format non supporté. Fichiers acceptés : PDF, images, Word (.docx) et Excel (.xlsx), sans macros.",
};

function startsWith(buf: Buffer, bytes: number[], offset = 0): boolean {
  if (buf.length < offset + bytes.length) return false;
  return bytes.every((b, i) => buf[offset + i] === b);
}

/**
 * Identify a file from its leading bytes.
 *
 * The multipart `Content-Type` is supplied by the client and means nothing —
 * an attacker sends `evil.html` labelled `image/png`, or a real PNG labelled
 * `text/html`. Only the bytes are authoritative.
 */
export function sniffMimeType(buffer: Buffer): SniffedMimeType | null {
  // PNG — \x89PNG\r\n\x1a\n
  if (startsWith(buffer, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  // JPEG — SOI marker
  if (startsWith(buffer, [0xff, 0xd8, 0xff])) return "image/jpeg";
  // GIF — GIF87a / GIF89a
  if (
    buffer
      .subarray(0, 6)
      .toString("latin1")
      .match(/^GIF8[79]a$/)
  )
    return "image/gif";
  // WEBP — RIFF....WEBP
  if (
    buffer.subarray(0, 4).toString("latin1") === "RIFF" &&
    buffer.subarray(8, 12).toString("latin1") === "WEBP"
  ) {
    return "image/webp";
  }
  // PDF — %PDF-
  if (buffer.subarray(0, 5).toString("latin1") === "%PDF-") return "application/pdf";
  // DOCX — a ZIP (PK\x03\x04) holding word/document.xml. Entry names are stored
  // uncompressed, so a byte search finds them. A .docm renamed to .docx carries
  // word/vbaProject.bin and is refused: macros have no business in a charter.
  if (startsWith(buffer, [0x50, 0x4b, 0x03, 0x04])) {
    const zip = buffer.toString("latin1");
    if (zip.includes("word/document.xml") && !zip.includes("vbaProject.bin")) {
      return DOCX_MIME_TYPE;
    }
    // XLSX: the same container holding xl/workbook.xml. A .xlsm carries
    // xl/vbaProject.bin and is refused for the same reason.
    if (zip.includes("xl/workbook.xml") && !zip.includes("vbaProject.bin")) {
      return XLSX_MIME_TYPE;
    }
  }
  return null;
}

/**
 * Determine an upload's real type and assert the slot accepts it.
 *
 * Returns the SNIFFED type and its canonical extension; callers persist those
 * rather than anything the client sent, so every downstream
 * `Content-Type: <stored>` response is serving a server-determined value.
 */
export function resolveUploadType(
  buffer: Buffer,
  kind: UploadKind,
): { mimeType: SniffedMimeType; extension: string } {
  const sniffed = sniffMimeType(buffer);
  const allowed = ALLOWED_BY_KIND[kind];
  if (!sniffed || !allowed.includes(sniffed)) {
    throw new BadRequestException({
      code: "UNSUPPORTED_FILE_TYPE",
      message: REJECTION_BY_KIND[kind],
    });
  }
  return { mimeType: sniffed, extension: EXTENSION_BY_MIME[sniffed] };
}
