import { BadRequestException } from "@nestjs/common";
import { TransactionDirection } from "@modules/treasury/transactions/dto/transaction.dto";

/**
 * One correction the treasurer made in the import preview, keyed by the source
 * line of the statement.
 *
 * These travel as a small JSON FILE part next to the statement, not as a
 * multipart text field. `uploadLimits` caps every non-file part at 8 kB and
 * multer ABORTS the request past that (`LIMIT_FIELD_VALUE`) rather than
 * truncating, and no exception filter turns that into anything but a bare 500.
 * At roughly 150 bytes a correction that ceiling lands around the 55th edited
 * line, which a treasurer correcting a full month would sail past. As a file
 * part the corrections are bounded by `fileSize` instead, and no security cap
 * has to be widened for them.
 */
export interface StatementPatch {
  sourceRow: number;
  /** Leave this line out of the import entirely. */
  exclude?: boolean;
  /** Import despite the "déjà présent" flag. Commits with a NULL fingerprint. */
  force?: boolean;
  date?: string;
  label?: string;
  amount?: number;
  direction?: TransactionDirection;
  operationType?: string | null;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Hand-validated rather than class-validator'd, because the payload arrives as
 * a file buffer and never passes through the global ValidationPipe. Anything
 * unrecognised is a 400, not a silently ignored field: these edits move money.
 */
export function parseStatementPatches(raw: Buffer | undefined): StatementPatch[] {
  if (!raw || raw.length === 0) return [];

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw.toString("utf8"));
  } catch {
    throw new BadRequestException("Corrections illisibles.");
  }
  if (!Array.isArray(parsed)) throw new BadRequestException("Corrections illisibles.");

  return parsed.map((entry, i) => {
    if (typeof entry !== "object" || entry === null) {
      throw new BadRequestException(`Correction ${i + 1} invalide.`);
    }
    const p = entry as Record<string, unknown>;
    const sourceRow = p.sourceRow;
    if (typeof sourceRow !== "number" || !Number.isInteger(sourceRow) || sourceRow < 1) {
      throw new BadRequestException(`Correction ${i + 1} : ligne source invalide.`);
    }

    const out: StatementPatch = { sourceRow };
    if (p.exclude !== undefined) out.exclude = Boolean(p.exclude);
    if (p.force !== undefined) out.force = Boolean(p.force);

    if (p.date !== undefined) {
      if (typeof p.date !== "string" || !DATE_RE.test(p.date)) {
        throw new BadRequestException(`Ligne ${sourceRow} : date invalide.`);
      }
      out.date = p.date;
    }
    if (p.label !== undefined) {
      if (typeof p.label !== "string" || p.label.trim() === "") {
        throw new BadRequestException(`Ligne ${sourceRow} : libellé vide.`);
      }
      out.label = p.label.trim().slice(0, 255);
    }
    if (p.amount !== undefined) {
      const amount = Number(p.amount);
      if (!Number.isFinite(amount) || amount < 0.01 || amount > 99_999_999.99) {
        throw new BadRequestException(`Ligne ${sourceRow} : montant invalide.`);
      }
      out.amount = Math.round(amount * 100) / 100;
    }
    if (p.direction !== undefined) {
      if (
        p.direction !== TransactionDirection.INCOME &&
        p.direction !== TransactionDirection.EXPENSE
      ) {
        throw new BadRequestException(`Ligne ${sourceRow} : sens invalide.`);
      }
      out.direction = p.direction;
    }
    if (p.operationType !== undefined) {
      if (p.operationType !== null && typeof p.operationType !== "string") {
        throw new BadRequestException(`Ligne ${sourceRow} : type d'opération invalide.`);
      }
      out.operationType =
        p.operationType === null ? null : p.operationType.trim().slice(0, 120) || null;
    }
    return out;
  });
}
