import { Injectable } from "@nestjs/common";
import * as XLSX from "xlsx";

export interface XlsxSheet {
  /** Tab name in the workbook (truncated to 31 chars per Excel's limit). */
  name: string;
  rows: Array<Record<string, unknown>>;
  /**
   * Optional explicit column order. If omitted, columns come from the keys of
   * the first row.
   */
  columns?: string[];
}

export interface XlsxBuffer {
  buffer: Buffer;
  mimeType: string;
  filename: string;
}

/**
 * Shared JSON → XLSX writer. Used by transactions export, mandate report,
 * account statements and any future tabular export. Synchronous internally
 * (XLSX.write is sync) but the API returns a Promise for callsite uniformity.
 */
@Injectable()
export class XlsxService {
  // eslint-disable-next-line @typescript-eslint/require-await
  async build(sheets: XlsxSheet[], filename: string): Promise<XlsxBuffer> {
    const wb = XLSX.utils.book_new();
    for (const sheet of sheets) {
      const ws = XLSX.utils.json_to_sheet(sheet.rows, {
        header: sheet.columns,
      });
      const safeName = sheet.name.slice(0, 31);
      XLSX.utils.book_append_sheet(wb, ws, safeName);
    }
    const buffer = XLSX.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer;
    return {
      buffer,
      mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      filename: filename.endsWith(".xlsx") ? filename : `${filename}.xlsx`,
    };
  }

  /** Sugar for single-sheet exports. */
  async buildSingleSheet(
    rows: Array<Record<string, unknown>>,
    sheetName: string,
    filename: string,
    columns?: string[],
  ): Promise<XlsxBuffer> {
    return this.build([{ name: sheetName, rows, columns }], filename);
  }
}
