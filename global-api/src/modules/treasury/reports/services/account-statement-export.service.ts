import { Injectable } from "@nestjs/common";
import { Readable } from "node:stream";
import { PdfService, type AccountStatementPdfGroup } from "@common/pdf/pdf.service";
import { XlsxService } from "@common/xlsx/xlsx.service";
import { FilesService } from "@common/files/files.service";
import { BdeInfoService } from "@modules/organizations/services/bde-info.service";
import type { AccountStatement, AccountStatementContext } from "./account-statement.service";

/** What the statement is about: the org, the pôle, or the one line. */
function subject(context: AccountStatementContext): string | null {
  if (context.scope === "ORG") return context.orgName;
  if (context.scope === "BDE_POLE") return context.bdePoleName && `Pôle ${context.bdePoleName}`;
  return context.spendingEntityName;
}

/**
 * The statement split the way the bilan splits it: each pôle with its lines,
 * then the lines outside any pôle, by name. A line's Solde restarts at 0, so
 * its last one is its sous-total. A pôle's relevé skips the pôle level, its
 * title already names it. Summed in cents so a line that nets to zero does not
 * print as -0,00.
 */
function groupByLine(statement: AccountStatement): AccountStatementPdfGroup[] {
  type Line = {
    cents: number;
    pole: { id: string; name: string } | null;
    group: AccountStatementPdfGroup;
  };
  const lines = new Map<string, Line>();
  for (const r of statement.rows) {
    const key = r.spendingEntityId ?? "";
    const line = lines.get(key) ?? {
      cents: 0,
      pole:
        statement.context.scope === "ORG" && r.bdePoleId
          ? { id: r.bdePoleId, name: r.bdePoleName ?? "" }
          : null,
      group: { name: r.spendingEntityName ?? "Non catégorisé", rows: [], groups: [], net: 0 },
    };
    const cents = Math.round(Number(r.amount) * 100);
    line.cents += r.direction === "INCOME" ? cents : -cents;
    line.group.net = line.cents / 100;
    line.group.rows.push({
      date: r.date,
      label: r.label,
      direction: r.direction,
      amount: Number(r.amount),
      runningBalance: line.group.net,
    });
    lines.set(key, line);
  }

  const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name);
  const poles = new Map<string, { cents: number; group: AccountStatementPdfGroup }>();
  const rest: AccountStatementPdfGroup[] = [];
  for (const line of lines.values()) {
    if (!line.pole) {
      rest.push(line.group);
      continue;
    }
    const pole = poles.get(line.pole.id) ?? {
      cents: 0,
      group: { name: `Pôle ${line.pole.name}`, rows: [], groups: [], net: 0 },
    };
    pole.cents += line.cents;
    pole.group.net = pole.cents / 100;
    pole.group.groups.push(line.group);
    poles.set(line.pole.id, pole);
  }
  const poleGroups = [...poles.values()].map((p) => p.group);
  for (const p of poleGroups) p.groups.sort(byName);
  return [...poleGroups.sort(byName), ...rest.sort(byName)];
}

/**
 * A rendered statement, ready to be piped to a response. Both formats are
 * normalised to a stream so callers need the same three lines regardless of
 * whether the bytes came from memory (XLSX) or from a generated file (PDF).
 */
export interface StatementExport {
  mimeType: string;
  filename: string;
  /** PDFs open inline in the browser's viewer; spreadsheets download. */
  disposition: "attachment" | "inline";
  stream: Readable;
}

/**
 * Renders a computed account statement to XLSX or PDF.
 *
 * Extracted from `ReportsController` so the A&C treasury endpoints can serve a
 * club its own statement in the same formats without duplicating the column
 * mapping and the legal PDF header — the two would drift apart, and the header
 * is a legal artefact.
 */
@Injectable()
export class AccountStatementExportService {
  constructor(
    private readonly pdf: PdfService,
    private readonly xlsx: XlsxService,
    private readonly files: FilesService,
    private readonly bdeInfo: BdeInfoService,
  ) {}

  /** Filesystem-safe label for the statement's subject. */
  private slug(statement: AccountStatement): string {
    return (subject(statement.context) ?? "releve")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "");
  }

  async toXlsx(statement: AccountStatement): Promise<StatementExport> {
    // Every key, in column order: the sheet takes its headers from the first row.
    const opening = statement.opening && {
      Date: statement.opening.date,
      Libellé: "Solde reporté",
      Entité: "",
      "Recette/Dépense": "",
      Montant: "",
      Moyen: "",
      Solde: Number(statement.opening.balance),
    };
    const movements = statement.rows.map((r) => ({
      Date: r.date,
      Libellé: r.label,
      Entité: r.spendingEntityName ?? "",
      "Recette/Dépense": r.direction === "INCOME" ? "Recette" : "Dépense",
      Montant: Number(r.amount),
      Moyen: r.paymentMethod,
      Solde: Number(r.runningBalance),
    }));
    const rows = opening ? [opening, ...movements] : movements;
    const periodSlug =
      statement.context.from && statement.context.to
        ? `${statement.context.from}_${statement.context.to}`
        : "periode-ouverte";
    const out = await this.xlsx.buildSingleSheet(
      rows,
      "Relevé de compte",
      `releve-${this.slug(statement)}-${periodSlug}.xlsx`,
    );
    return {
      mimeType: out.mimeType,
      filename: out.filename,
      disposition: "attachment",
      stream: Readable.from(out.buffer),
    };
  }

  async toPdf(statement: AccountStatement): Promise<StatementExport> {
    const bdeInfo = await this.bdeInfo.get().catch(() => null);
    const pdfPath = await this.pdf.generateAccountStatement({
      title: `Relevé de compte : ${subject(statement.context) ?? ""}`,
      subtitle:
        statement.context.scope === "SPENDING_ENTITY" && statement.context.orgName
          ? `Entité ${statement.context.spendingEntityName} · sous ${statement.context.orgName}`
          : null,
      period: { from: statement.context.from, to: statement.context.to },
      opening: statement.opening && {
        date: statement.opening.date,
        balance: Number(statement.opening.balance),
      },
      rows: statement.rows.map((r) => ({
        date: r.date,
        label: r.label,
        direction: r.direction,
        amount: Number(r.amount),
        runningBalance: Number(r.runningBalance),
      })),
      // One line's relevé has nothing to split.
      groups: statement.context.scope === "SPENDING_ENTITY" ? null : groupByLine(statement),
      totals: {
        income: Number(statement.totals.income),
        expense: Number(statement.totals.expense),
        net: Number(statement.totals.net),
        count: statement.totals.count,
      },
      // The BDE's legal identity, not the club's: the BDE is the legal entity
      // that holds a club's money, so it heads the club's statement too.
      legalHeader: bdeInfo
        ? {
            organizationName: bdeInfo.name,
            address: bdeInfo.legalInfo.address,
            postalCode: bdeInfo.legalInfo.postalCode,
            city: bdeInfo.legalInfo.city,
            siren: bdeInfo.legalInfo.siren,
            siret: bdeInfo.legalInfo.siret,
            rna: bdeInfo.legalInfo.rna,
            formeJuridique: bdeInfo.legalInfo.formeJuridique,
            contactEmail: bdeInfo.legalInfo.contactEmail ?? bdeInfo.contactEmail ?? undefined,
          }
        : null,
      generatedAt: new Date(),
    });

    // Stream the generated file rather than returning its path: there is no
    // public /api/files route, so a path the client then GETs would 404.
    return {
      mimeType: "application/pdf",
      filename: `releve-${this.slug(statement)}.pdf`,
      disposition: "inline",
      stream: await this.files.openStream(pdfPath),
    };
  }
}
