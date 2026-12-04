import { Injectable, Logger } from "@nestjs/common";
import { createWriteStream, promises as fs } from "node:fs";
import * as path from "node:path";
// pdfkit's CJS export IS the constructor — no `.default` wrapper. Our tsconfig
// has `esModuleInterop: false`, so `import PDFDocument from "pdfkit"` compiles
// to `pdfkit_1.default(...)` which is undefined at runtime. Use the CJS-style
// import to reference the constructor directly.
// eslint-disable-next-line @typescript-eslint/no-require-imports
import PDFDocument = require("pdfkit");
import { BDE_LOGO_PNG_BASE64 } from "./bde-logo";
import { resolveStorageRoots, type TreasuryBucket } from "@common/files/storage-roots";

/**
 * House style — shared by every generated document (ODR, relevé, mandate…).
 * Palette is lifted from the official BDE NDF template.
 */
const BRAND = {
  blue: "#2A3990",
  violet: "#6D64E8",
  magenta: "#E01B84",
  ink: "#0a0a0b",
  muted: "#71717a",
  faint: "#a1a1aa",
  rule: "#e4e4e7",
  zebra: "#f7f7fb",
  headFill: "#2A3990",
  headText: "#ffffff",
} as const;

type PdfDoc = InstanceType<typeof PDFDocument>;

const LOGO_BUFFER: Buffer = Buffer.from(BDE_LOGO_PNG_BASE64, "base64");
const LOGO_RATIO = 462 / 556; // width / height of the source PNG

const dateFmtLong = new Intl.DateTimeFormat("fr-FR", {
  day: "2-digit",
  month: "long",
  year: "numeric",
});
const eurFmt = new Intl.NumberFormat("fr-FR", { style: "currency", currency: "EUR" });
// fr-FR groups thousands with U+202F, which the standard Helvetica (WinAnsi) cannot
// encode and PDFKit prints as a stray glyph. Swap it for a no-break space.
const moneyFmt = { format: (n: number) => eurFmt.format(n).replace(/\u202f/g, "\u00a0") };

export interface PdfLegalHeader {
  organizationName: string;
  address?: string;
  postalCode?: string;
  city?: string;
  siren?: string;
  siret?: string;
  rna?: string;
  formeJuridique?: string;
  contactEmail?: string;
}

export interface OdrData {
  ndfNumber: string;
  odrNumber: string;
  title: string;
  amount: number;
  claimant: {
    firstName: string;
    lastName: string;
    address: string;
    postalCode: string;
    city: string;
    iban?: string | null;
  };
  /** Org the expense is charged to (e.g. "BDE INSA HdF" or "BDA"). */
  chargedOrg: string;
  approvedAt: Date;
  /** Number of justificatifs attached to the original NDF. */
  attachmentsCount: number;
  /** BDE legal info rendered at the top of the page. */
  legalHeader?: PdfLegalHeader | null;
}

export interface MandateReportPdfRow {
  parentOrgName: string;
  entityName: string;
  income: number;
  expense: number;
  difference: number;
}

export interface MandateReportPdfData {
  mandateYear: string;
  rows: MandateReportPdfRow[];
  totals: { income: number; expense: number; difference: number };
  generatedAt: Date;
}

export interface AccountStatementPdfRow {
  date: string;
  label: string;
  direction: "INCOME" | "EXPENSE";
  amount: number;
  runningBalance: number;
}

/**
 * One block of a grouped relevé: a pôle, whose lines are in `groups`, or a
 * line, whose movements are in `rows` with a Solde restarting at 0, so its last
 * Solde is `net`.
 */
export interface AccountStatementPdfGroup {
  name: string;
  rows: AccountStatementPdfRow[];
  groups: AccountStatementPdfGroup[];
  net: number;
}

export interface AccountStatementPdfData {
  title: string;
  subtitle?: string | null;
  period: { from: string | null; to: string | null };
  /** Balance carried in from before `period.from`, drawn as the first row. */
  opening?: { date: string; balance: number } | null;
  rows: AccountStatementPdfRow[];
  /**
   * Drawn instead of `rows` when set. No Solde runs across blocks, so the
   * opening balance and the closing one move down to the totals.
   */
  groups?: AccountStatementPdfGroup[] | null;
  totals: { income: number; expense: number; net: number; count: number };
  legalHeader?: PdfLegalHeader | null;
  generatedAt: Date;
}

@Injectable()
export class PdfService {
  private readonly logger = new Logger(PdfService.name);
  private readonly treasuryDir: string;

  constructor() {
    // Every document this service generates (ODR, mandate report, account
    // statement) is a treasury artefact, so they all land on the treasury
    // volume rather than the nightly-backed-up uploads one. Typing each
    // `bucket` local as TreasuryBucket below makes that a compile-time fact
    // rather than a convention.
    this.treasuryDir = resolveStorageRoots().treasury;
  }

  /**
   * Build a single-page Ordre de Remboursement PDF for an approved NDF.
   * Returns the file path relative to its storage root (storable in DB).
   */
  async generateOdr(data: OdrData): Promise<string> {
    const bucket: TreasuryBucket = "odr";
    const dir = path.join(this.treasuryDir, bucket);
    await fs.mkdir(dir, { recursive: true });

    const filename = `${data.odrNumber}.pdf`;
    const absolute = path.join(dir, filename);

    await new Promise<void>((resolve, reject) => {
      const doc = new PDFDocument({ size: "A4", margin: 56 });
      const stream = doc.pipe(createWriteStream(absolute));
      stream.on("finish", () => resolve());
      stream.on("error", reject);

      this.renderOdr(doc, data);
      doc.end();
    });

    this.logger.log(`Generated ODR ${data.odrNumber} → ${filename}`);
    return path.join(bucket, filename);
  }

  private renderOdr(doc: PdfDoc, data: OdrData): void {
    this.brandHeader(doc, {
      title: "Ordre de Remboursement",
      subtitle: `${data.odrNumber} · pour ${data.ndfNumber}`,
      legal: data.legalHeader,
    });

    this.kvRow(doc, "Date d'approbation", dateFmtLong.format(data.approvedAt));
    this.kvRow(doc, "Organisation imputée", data.chargedOrg);
    this.kvRow(doc, "Justificatifs joints", String(data.attachmentsCount));

    doc.moveDown(1);
    this.sectionTitle(doc, "Bénéficiaire");
    this.kvRow(doc, "Nom", `${data.claimant.firstName} ${data.claimant.lastName}`);
    this.kvRow(doc, "Adresse", data.claimant.address);
    this.kvRow(doc, "Code postal / Ville", `${data.claimant.postalCode} ${data.claimant.city}`);
    if (data.claimant.iban) {
      this.kvRow(doc, "IBAN", data.claimant.iban);
    }

    doc.moveDown(1);
    this.sectionTitle(doc, "Détail");
    this.kvRow(doc, "Intitulé", data.title);
    this.kvRow(doc, "Montant à rembourser", moneyFmt.format(data.amount));

    doc.moveDown(2.5);
    this.signatureBlock(doc, "Signature du trésorier :", doc.y);
    this.brandFooter(doc);
  }

  private kvRow(doc: PdfDoc, label: string, value: string): void {
    const x = doc.page.margins.left;
    const startY = doc.y;
    doc
      .font("Helvetica")
      .fontSize(10)
      .fillColor(BRAND.muted)
      .text(label, x, startY, { width: 170, continued: false });
    doc.fillColor(BRAND.ink).text(value, x + 180, startY, { width: 320 });
    doc.moveDown(0.3);
  }

  private sectionTitle(doc: PdfDoc, label: string): void {
    const x = doc.page.margins.left;
    const width = doc.page.width - doc.page.margins.left - doc.page.margins.right;
    doc
      .font("Helvetica-Bold")
      .fontSize(10)
      .fillColor(BRAND.blue)
      .text(label.toUpperCase(), x, doc.y, { characterSpacing: 0.5 });
    doc
      .moveTo(x, doc.y + 1)
      .lineTo(x + width, doc.y + 1)
      .lineWidth(0.75)
      .strokeColor(BRAND.rule)
      .stroke();
    doc.moveDown(0.5);
    doc.font("Helvetica");
  }

  /**
   * Shared branded header for every document: logo (top-right), BDE legal
   * identity block (top-left), a brand-blue rule, then the document title +
   * meta line. Leaves the cursor just below the title band.
   */
  private brandHeader(
    doc: PdfDoc,
    opts: {
      title: string;
      meta?: string | null;
      subtitle?: string | null;
      legal?: PdfLegalHeader | null;
    },
  ): void {
    const left = doc.page.margins.left;
    const right = doc.page.width - doc.page.margins.right;
    const top = doc.page.margins.top;

    // Logo, top-right.
    const logoH = 46;
    const logoW = logoH * LOGO_RATIO;
    try {
      doc.image(LOGO_BUFFER, right - logoW, top, { height: logoH });
    } catch {
      // If the logo ever fails to decode, skip it rather than break the doc.
    }

    // Org identity, top-left.
    const legal = opts.legal;
    const orgName = legal?.organizationName ?? "BDE INSA Hauts-de-France";
    let y = top;
    doc
      .font("Helvetica-Bold")
      .fontSize(13)
      .fillColor(BRAND.blue)
      .text(orgName, left, y, {
        width: right - left - logoW - 16,
      });
    y = doc.y + 1;
    doc.font("Helvetica").fontSize(8.5).fillColor(BRAND.muted);
    const idLine = [
      legal?.formeJuridique,
      legal?.siren ? `SIREN ${legal.siren}` : null,
      legal?.rna ? `RNA ${legal.rna}` : null,
    ]
      .filter(Boolean)
      .join(" · ");
    const addrLines = [
      legal?.address,
      [legal?.postalCode, legal?.city].filter(Boolean).join(" ").trim() || null,
      legal?.contactEmail,
      idLine || null,
    ].filter((l): l is string => Boolean(l));
    for (const line of addrLines) {
      doc.text(line, left, y, { width: right - left - logoW - 16 });
      y = doc.y;
    }

    // Brand rule below the header band.
    const ruleY = Math.max(y, top + logoH) + 8;
    doc.moveTo(left, ruleY).lineTo(right, ruleY).lineWidth(1.5).strokeColor(BRAND.blue).stroke();

    // Title + meta.
    let ty = ruleY + 12;
    doc
      .font("Helvetica-Bold")
      .fontSize(17)
      .fillColor(BRAND.ink)
      .text(opts.title, left, ty, {
        width: right - left,
      });
    ty = doc.y;
    if (opts.subtitle) {
      doc
        .font("Helvetica")
        .fontSize(10)
        .fillColor(BRAND.muted)
        .text(opts.subtitle, left, ty, {
          width: right - left,
        });
      ty = doc.y;
    }
    if (opts.meta) {
      doc
        .font("Helvetica")
        .fontSize(9)
        .fillColor(BRAND.muted)
        .text(opts.meta, left, ty, {
          width: right - left,
        });
    }
    doc.moveDown(1);
    doc.x = left;
  }

  /** Footer line shown at the bottom of the current page. */
  private brandFooter(doc: PdfDoc): void {
    const left = doc.page.margins.left;
    const right = doc.page.width - doc.page.margins.right;
    const y = doc.page.height - doc.page.margins.bottom + 6;
    doc.moveTo(left, y).lineTo(right, y).lineWidth(0.5).strokeColor(BRAND.rule).stroke();
    // Writing text below the bottom-margin boundary makes pdfkit auto-insert a
    // blank page. Temporarily drop the bottom margin to 0 so the footer stays
    // on the current page, then restore it.
    const savedBottom = doc.page.margins.bottom;
    doc.page.margins.bottom = 0;
    doc
      .font("Helvetica")
      .fontSize(7.5)
      .fillColor(BRAND.faint)
      .text(
        "Document généré automatiquement par la plateforme BDE INSA Hauts-de-France.",
        left,
        y + 4,
        { width: right - left, align: "center", lineBreak: false },
      );
    doc.page.margins.bottom = savedBottom;
  }

  /** Signature line + caption, drawn at the given y on the current page. */
  private signatureBlock(doc: PdfDoc, label: string, y: number): void {
    const left = doc.page.margins.left;
    doc.font("Helvetica").fontSize(10).fillColor(BRAND.ink).text(label, left, y);
    doc
      .lineWidth(0.5)
      .strokeColor(BRAND.faint)
      .moveTo(left, y + 42)
      .lineTo(left + 240, y + 42)
      .stroke();
  }

  /**
   * Build the mandate report PDF: recettes, dépenses and their difference per
   * spending entity over the mandate. Layout fits A4 landscape.
   */
  async generateMandateReport(data: MandateReportPdfData): Promise<string> {
    const bucket: TreasuryBucket = "mandate";
    const dir = path.join(this.treasuryDir, bucket);
    await fs.mkdir(dir, { recursive: true });

    const filename = `mandate-${data.mandateYear}-${data.generatedAt.getTime()}.pdf`;
    const absolute = path.join(dir, filename);

    await new Promise<void>((resolve, reject) => {
      const doc = new PDFDocument({ size: "A4", layout: "landscape", margin: 40 });
      const stream = doc.pipe(createWriteStream(absolute));
      stream.on("finish", () => resolve());
      stream.on("error", reject);
      this.renderMandateReport(doc, data);
      doc.end();
    });

    this.logger.log(`Generated mandate report → ${filename}`);
    return path.join(bucket, filename);
  }

  private renderMandateReport(doc: PdfDoc, data: MandateReportPdfData): void {
    this.brandHeader(doc, {
      title: "Rapport de mandat",
      meta: `Mandat ${data.mandateYear} · généré le ${dateFmtLong.format(data.generatedAt)}`,
    });

    // Table header
    const cols: Array<{ label: string; w: number; align?: "left" | "right" }> = [
      { label: "Pôle / parent", w: 180 },
      { label: "Entité", w: 250 },
      { label: "Recettes", w: 110, align: "right" },
      { label: "Dépenses", w: 110, align: "right" },
      { label: "Différence", w: 110, align: "right" },
    ];

    const startX = doc.page.margins.left;
    let y = doc.y;

    const drawRow = (
      values: string[],
      opts: { fill?: string; header?: boolean; bold?: boolean } = {},
    ) => {
      const rowHeight = 18;
      const totalWidth = cols.reduce((s, c) => s + c.w, 0);
      if (opts.header) {
        doc.rect(startX, y, totalWidth, rowHeight).fillColor(BRAND.headFill).fill();
      } else if (opts.fill) {
        doc.rect(startX, y, totalWidth, rowHeight).fillColor(opts.fill).fill();
      }
      let x = startX;
      for (let i = 0; i < cols.length; i++) {
        const c = cols[i];
        doc
          .fillColor(opts.header ? BRAND.headText : BRAND.ink)
          .font(opts.header || opts.bold ? "Helvetica-Bold" : "Helvetica")
          .fontSize(9)
          .text(values[i] ?? "", x + 4, y + 5, { width: c.w - 8, align: c.align ?? "left" });
        x += c.w;
      }
      y += rowHeight;
    };

    drawRow(
      cols.map((c) => c.label),
      { header: true },
    );

    let zebra = false;
    for (const r of data.rows) {
      drawRow(
        [
          r.parentOrgName,
          r.entityName,
          moneyFmt.format(r.income),
          moneyFmt.format(r.expense),
          moneyFmt.format(r.difference),
        ],
        { fill: zebra ? BRAND.zebra : undefined },
      );
      zebra = !zebra;
      // Repaginate if close to the bottom margin.
      if (y > doc.page.height - 80) {
        doc.addPage();
        y = doc.page.margins.top;
      }
    }

    // Totals row
    drawRow(
      [
        "Total",
        "",
        moneyFmt.format(data.totals.income),
        moneyFmt.format(data.totals.expense),
        moneyFmt.format(data.totals.difference),
      ],
      { fill: "#eef0fa", bold: true },
    );

    this.brandFooter(doc);
  }

  /**
   * Build the per-org or per-spending-entity account statement PDF. A4
   * portrait, BDE legal header, table of transactions with per-row running
   * balance, totals + signature block.
   */
  async generateAccountStatement(data: AccountStatementPdfData): Promise<string> {
    const bucket: TreasuryBucket = "statements";
    const dir = path.join(this.treasuryDir, bucket);
    await fs.mkdir(dir, { recursive: true });

    const safe = data.title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "");
    const filename = `statement-${safe}-${data.generatedAt.getTime()}.pdf`;
    const absolute = path.join(dir, filename);

    await new Promise<void>((resolve, reject) => {
      const doc = new PDFDocument({ size: "A4", margin: 48 });
      const stream = doc.pipe(createWriteStream(absolute));
      stream.on("finish", () => resolve());
      stream.on("error", reject);
      this.renderAccountStatement(doc, data);
      doc.end();
    });

    this.logger.log(`Generated account statement → ${filename}`);
    return path.join(bucket, filename);
  }

  private renderAccountStatement(doc: PdfDoc, data: AccountStatementPdfData): void {
    const periodLabel =
      data.period.from && data.period.to
        ? `Période du ${dateFmtLong.format(new Date(data.period.from))} au ${dateFmtLong.format(
            new Date(data.period.to),
          )}`
        : data.period.from
          ? `À partir du ${dateFmtLong.format(new Date(data.period.from))}`
          : data.period.to
            ? `Jusqu'au ${dateFmtLong.format(new Date(data.period.to))}`
            : "Période entière du registre";

    this.brandHeader(doc, {
      title: data.title,
      subtitle: data.subtitle ?? null,
      meta: `${periodLabel} · généré le ${dateFmtLong.format(data.generatedAt)}`,
      legal: data.legalHeader,
    });

    const cols: Array<{ label: string; w: number; align?: "left" | "right" }> = [
      { label: "Date", w: 65 },
      { label: "Libellé", w: 275 },
      { label: "R/D", w: 30 },
      { label: "Montant", w: 70, align: "right" },
      { label: "Solde", w: 70, align: "right" },
    ];

    const startX = doc.page.margins.left;
    const totalWidth = cols.reduce((s, c) => s + c.w, 0);
    let y = doc.y;
    let zebra = false;

    /**
     * `heading` draws values[0] bold across the whole width, indented by that
     * many points. `keep` rows must fit under this one, so a heading never ends
     * a page without its first line.
     */
    const drawRow = (
      values: string[],
      opts: {
        fill?: string;
        header?: boolean;
        bold?: boolean;
        heading?: number;
        keep?: number;
      } = {},
    ) => {
      const rowHeight = 16;
      if (!opts.header && y + rowHeight * (opts.keep ?? 0) > doc.page.height - 100) {
        doc.addPage();
        y = doc.page.margins.top;
        drawRow(
          cols.map((c) => c.label),
          { header: true },
        );
        zebra = false;
      }
      if (opts.header) {
        doc.rect(startX, y, totalWidth, rowHeight).fillColor(BRAND.headFill).fill();
      } else if (opts.fill) {
        doc.rect(startX, y, totalWidth, rowHeight).fillColor(opts.fill).fill();
      }
      if (opts.heading !== undefined) {
        doc
          .fillColor(BRAND.blue)
          .font("Helvetica-Bold")
          .fontSize(8.5)
          .text(values[0], startX + 4 + opts.heading, y + 4, {
            width: totalWidth - 8 - opts.heading,
          });
        y += rowHeight;
        return;
      }
      let x = startX;
      for (let i = 0; i < cols.length; i++) {
        const c = cols[i];
        doc
          .fillColor(opts.header ? BRAND.headText : BRAND.ink)
          .font(opts.header || opts.bold ? "Helvetica-Bold" : "Helvetica")
          .fontSize(8.5)
          .text(values[i] ?? "", x + 4, y + 4, { width: c.w - 8, align: c.align ?? "left" });
        x += c.w;
      }
      y += rowHeight;
    };

    const drawMovement = (r: AccountStatementPdfRow) => {
      drawRow(
        [
          r.date,
          r.label,
          r.direction === "INCOME" ? "R" : "D",
          moneyFmt.format(r.amount),
          moneyFmt.format(r.runningBalance),
        ],
        { fill: zebra ? BRAND.zebra : undefined },
      );
      zebra = !zebra;
    };

    const drawGroup = (g: AccountStatementPdfGroup, depth: number) => {
      // A pôle keeps its first line's heading and first movement with it.
      drawRow([g.name], { heading: depth * 12, keep: g.groups.length ? 2 : 1 });
      zebra = false;
      for (const child of g.groups) drawGroup(child, depth + 1);
      g.rows.forEach(drawMovement);
      drawRow(["", `Sous-total ${g.name}`, "", "", moneyFmt.format(g.net)], {
        bold: true,
        fill: "#eef0fa",
      });
    };

    drawRow(
      cols.map((c) => c.label),
      { header: true },
    );

    if (data.groups) {
      for (const g of data.groups) drawGroup(g, 0);
    } else {
      if (data.opening) {
        drawRow(
          [data.opening.date, "Solde reporté", "", "", moneyFmt.format(data.opening.balance)],
          { bold: true },
        );
      }
      data.rows.forEach(drawMovement);
    }

    if (data.rows.length === 0) {
      doc.moveDown(0.5);
      doc
        .font("Helvetica")
        .fontSize(9)
        .fillColor(BRAND.muted)
        .text("Aucune transaction sur la période sélectionnée.", startX, y + 8);
      y += 24;
    }

    type Total = [label: string, value: string, color?: string];
    const { opening } = data;
    const totals: Total[] = [
      // Grouped, the table has no Solde reporté row: say it here.
      ...(opening && data.groups
        ? [["Solde reporté :", moneyFmt.format(opening.balance)] as Total]
        : []),
      ["Total recettes :", moneyFmt.format(data.totals.income)],
      ["Total dépenses :", moneyFmt.format(data.totals.expense)],
      ["Net :", moneyFmt.format(data.totals.net), BRAND.blue],
      // With a solde reporté, Net is the period's result, not what the account
      // holds, and a treasurer read one for the other: print the balance too.
      ...(opening
        ? [["Solde du compte :", moneyFmt.format(opening.balance + data.totals.net)] as Total]
        : []),
      ["Écritures :", String(data.totals.count)],
    ];
    // Totals and signature are one block: start it on a new page rather than
    // let pdfkit split it wherever the table ended.
    if (y + 16 + totals.length * 14 + 76 > doc.page.height - doc.page.margins.bottom) {
      doc.addPage();
      y = doc.page.margins.top;
    }
    const totalsY = y + 16;
    totals.forEach(([label, value, color], i) => {
      doc
        .fontSize(10)
        .fillColor(color ?? BRAND.ink)
        .font("Helvetica-Bold")
        .text(label, startX, totalsY + i * 14);
      doc.font("Helvetica").text(value, startX + 110, totalsY + i * 14);
    });

    this.signatureBlock(doc, "Signature du trésorier :", totalsY + totals.length * 14 + 34);
    this.brandFooter(doc);
  }
}
