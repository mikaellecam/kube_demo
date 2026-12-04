/**
 * Multer limits for every upload route.
 *
 * Each site used to set `fileSize` and nothing else, which leaves busboy's own
 * defaults in place for everything that is NOT a file: `fields: Infinity`,
 * `parts: Infinity`, `fieldSize: 1 MB`. Multer's storage is `memoryStorage()`
 * (no `storage` or `dest` is passed anywhere, and there is no
 * `MulterModule.register`), so every part is buffered in memory before the
 * handler runs — and non-file parts were accumulated into `req.body` with no
 * aggregate cap at all. A single authenticated request could carry hundreds of
 * 1 MB text fields alongside its files.
 *
 * File COUNT was already enforced by multer, and `fileSize` bounds each file, so
 * this closes the remaining dimension. `fieldSize` is cut to 8 kB because no DTO
 * on an upload route has a legitimately large text field; `parts` allows the
 * files plus generous headroom for the DTO's own fields.
 *
 * Note the JSON body limit is separate and unaffected: Express's default 100 kB
 * applies there, since main.ts registers no bodyParser override.
 */
export function uploadLimits(opts: { fileSize: number; files: number }) {
  return {
    fileSize: opts.fileSize,
    files: opts.files,
    /** Non-file parts. Enough for any DTO on these routes, not unbounded. */
    fields: 25,
    /** Total parts = files + fields, with headroom. */
    parts: opts.files + 30,
    /** Per non-file field. Default is 1 MB, which is far more than any DTO needs. */
    fieldSize: 8 * 1024,
    /** Guards against absurd field names being used to inflate a request. */
    fieldNameSize: 100,
  };
}

/** 2 MB single image — A&C logos, feed/event covers, place and info-content images. */
export const IMAGE_UPLOAD_LIMITS = uploadLimits({ fileSize: 2 * 1024 * 1024, files: 1 });

/** 4 MB single image — BDE pôle team photos, which are shown larger. */
export const TEAM_PHOTO_UPLOAD_LIMITS = uploadLimits({ fileSize: 4 * 1024 * 1024, files: 1 });

/**
 * 5 MB × 5 documents — NDF justificatifs, transaction attachments, treasury
 * request supporting documents. Worst case 25 MB buffered per request; the
 * @ThrottleUpload tier bounds how many such requests one user can issue.
 */
export const DOCUMENT_UPLOAD_LIMITS = uploadLimits({ fileSize: 5 * 1024 * 1024, files: 5 });

/**
 * 15 MB single document — an A&C document filing, and the signed charter.
 *
 * Larger than the 5 MB treasury tier because these are SCANNED rather than
 * exported: a colour scan of a four-page charter signed by hand clears 5 MB
 * routinely, and the alternative is telling an association to re-scan in black
 * and white before it can comply. One file per request, so the worst case
 * buffered in memory is 15 MB rather than the treasury tier's 25 MB.
 */
export const AC_DOCUMENT_UPLOAD_LIMITS = uploadLimits({ fileSize: 15 * 1024 * 1024, files: 1 });

/**
 * 15 MB single document — an event project's file (GENERAL-165): contracts,
 * venue agreements, insurance certificates, often scanned, so the A&C tier.
 */
export const EVENT_PROJECT_DOCUMENT_UPLOAD_LIMITS = uploadLimits({
  fileSize: 15 * 1024 * 1024,
  files: 1,
});

/**
 * 15 MB, TWO files: a blank charter as PDF plus its optional Word copy, uploaded
 * together as one version.
 */
export const AC_CHARTER_TEMPLATE_UPLOAD_LIMITS = uploadLimits({
  fileSize: 15 * 1024 * 1024,
  files: 2,
});

/**
 * 2 MB single spreadsheet — a list of names (permanence accepted list). Sized for
 * a few hundred rows; a file larger than this is not the list we were promised.
 */
export const SPREADSHEET_IMPORT_UPLOAD_LIMITS = uploadLimits({
  fileSize: 2 * 1024 * 1024,
  files: 1,
});

/**
 * 2 MB single spreadsheet — the rentrée cotisation sheet. Sized like the list
 * above for the same reason: a few hundred rows of names, and anything larger is not
 * the file we were promised.
 */
export const COTISATION_IMPORT_UPLOAD_LIMITS = uploadLimits({
  fileSize: 2 * 1024 * 1024,
  files: 1,
});

/**
 * 2 MB, TWO files: the LCL statement, plus the treasurer's corrections as a
 * small JSON file alongside it.
 *
 * `files: 2` is the whole reason this is not `SPREADSHEET_IMPORT_UPLOAD_LIMITS`, which
 * caps at one and would reject the corrections at the multer layer. The
 * corrections ride as a FILE rather than a text field because `fieldSize` here
 * is 8 kB and multer aborts the request past it instead of truncating, which
 * lands as a bare 500 somewhere around the 55th edited line.
 */
export const BANK_STATEMENT_IMPORT_UPLOAD_LIMITS = uploadLimits({
  fileSize: 2 * 1024 * 1024,
  files: 2,
});
