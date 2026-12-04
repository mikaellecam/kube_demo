import type { Response } from "express";

/**
 * Types safe to render in the browser tab. Everything else is forced to
 * download, so it cannot execute on this origin.
 */
const INLINE_SAFE = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
  "application/pdf",
]);

/**
 * Strip anything that could break out of the quoted `filename="..."` parameter
 * (quotes, backslashes, CR/LF) or smuggle in a second header.
 */
function sanitiseFilename(filename: string): string {
  const cleaned = filename.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 100);
  return cleaned.length > 0 ? cleaned : "fichier";
}

/**
 * Write the headers for serving a stored file.
 *
 * Uploads are now sniffed and stored with a server-determined type, but rows
 * written BEFORE that fix can still carry an arbitrary client-supplied
 * `mimeType` — including `text/html`. Replaying that verbatim with
 * `Content-Disposition: inline` is stored XSS on the API origin: a script in a
 * fake "justificatif" runs with the viewing treasurer's session. So this
 * refuses to echo an unknown type at all — anything outside the inline-safe set
 * degrades to an `application/octet-stream` attachment.
 *
 * `nosniff` is set unconditionally: without it a browser may disregard the
 * declared type and content-sniff its way to HTML anyway.
 */
export function setStoredFileHeaders(res: Response, mimeType: string, filename: string): void {
  const isSafe = INLINE_SAFE.has(mimeType);
  res.setHeader("Content-Type", isSafe ? mimeType : "application/octet-stream");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader(
    "Content-Disposition",
    `${isSafe ? "inline" : "attachment"}; filename="${sanitiseFilename(filename)}"`,
  );
}
