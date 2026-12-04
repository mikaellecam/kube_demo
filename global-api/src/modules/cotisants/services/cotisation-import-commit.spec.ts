import { describe, expect, it, vi } from "vitest";
import type { Database } from "@common/database/database.module";
import { AuthGroup, type AuthenticatedUser } from "@common/auth/types";
import type { AuditService } from "@common/audit/audit.service";
import type { StudentResolverService } from "@modules/students/services/student-resolver.service";
import { CotisationImportService } from "./cotisation-import.service";
import type { CotisantsService } from "./cotisants.service";
import { isUniqueViolation, paidAtFor, validateRowForCommit } from "./cotisation-import-commit";
import type { CotisationImportRow } from "../entities/cotisation-import-row.schema";
import type { CotisationImport } from "../entities/cotisation-import.schema";

describe("validateRowForCommit", () => {
  it("refuses a row with no date, which would have no treasury batch", () => {
    const check = validateRowForCommit({ paidOn: null, paymentMethod: "ESPECES" });
    expect(check.ok).toBe(false);
    expect(check).toMatchObject({ error: expect.stringContaining("Aucune date de paiement") });
  });

  it("refuses a row with no payment method, which would reach no ledger line", () => {
    // The nastiest of the two: the student would count as a cotisant while the
    // treasury never sees the money, and nothing looks wrong from either side.
    const check = validateRowForCommit({ paidOn: "2026-09-05", paymentMethod: null });
    expect(check.ok).toBe(false);
    expect(check).toMatchObject({ error: expect.stringContaining("Aucun moyen de paiement") });
  });

  it("hands back the validated values already narrowed", () => {
    expect(validateRowForCommit({ paidOn: "2026-09-05", paymentMethod: "CARTE" })).toEqual({
      ok: true,
      paidOn: "2026-09-05",
      paymentMethod: "CARTE",
    });
  });
});

describe("paidAtFor", () => {
  const parisDay = (d: Date) =>
    new Intl.DateTimeFormat("en-CA", {
      timeZone: "Europe/Paris",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(d);

  it("lands on the day written on the sheet, read the way the treasury reads it", () => {
    // CotisationBatchesService derives the batch day by formatting in
    // Europe/Paris. Midnight UTC is one hour from the previous day in winter and
    // two in summer; noon is safe on both sides of the DST change.
    for (const day of ["2026-01-15", "2026-03-29", "2026-09-05", "2026-10-25", "2026-12-31"]) {
      expect(parisDay(paidAtFor(day))).toBe(day);
    }
  });
});

describe("isUniqueViolation", () => {
  it("recognises the partial unique that guards a re-run", () => {
    expect(isUniqueViolation({ code: "23505" })).toBe(true);
    expect(isUniqueViolation({ code: "23503" })).toBe(false);
    expect(isUniqueViolation(new Error("boom"))).toBe(false);
    expect(isUniqueViolation(null)).toBe(false);
  });
});

/**
 * Minimal Drizzle double for exactly the two chains `commitRow` issues: an
 * `update().set().where()` it awaits, and a `select().from().where().limit()`
 * that resolves the student it was told to attach to. A differently shaped query
 * fails loudly rather than silently returning nothing.
 */
function dbDouble(studentRows: unknown[]) {
  const updates: Record<string, unknown>[] = [];
  const selectChain = {
    from: () => selectChain,
    where: () => selectChain,
    limit: () => Promise.resolve(studentRows),
  };
  const db = {
    select: () => selectChain,
    update: () => ({
      set: (patch: Record<string, unknown>) => {
        updates.push(patch);
        return { where: () => Promise.resolve(undefined) };
      },
    }),
  } as unknown as Database;
  return { db, updates };
}

const actor: AuthenticatedUser = {
  sub: "bdi-user",
  email: "bdi@insahdf.fr",
  name: "BDI",
  isRoleAccount: false,
  fullAccess: true,
  groups: ["bdi"],
  group: AuthGroup.BDI,
  orgId: null,
  grants: [],
};

const IMPORT = {
  id: "imp-1",
  label: "Cotisations rentrée 2026",
  mandateYear: "2026-2027",
} as CotisationImport;

function row(over: Partial<CotisationImportRow> = {}): CotisationImportRow {
  return {
    id: "row-1",
    importId: "imp-1",
    sheetName: "Feuille1",
    sourceRow: 3,
    firstName: "Nils",
    lastName: "PETEIL",
    promotion: "5A",
    phone: "0783771577",
    paymentMethod: "ESPECES",
    cotisationType: "DEMI",
    paidOn: "2026-09-05",
    schoolEmail: null,
    decision: "ATTACH",
    decidedStudentId: "student-1",
    outcome: "PENDING",
    ...over,
  } as CotisationImportRow;
}

function build(opts: {
  studentRows?: unknown[];
  createForImport?: CotisantsService["createForImport"];
  resolveOrCreate?: StudentResolverService["resolveOrCreate"];
}) {
  const { db, updates } = dbDouble(opts.studentRows ?? [{ id: "student-1" }]);
  const cotisants = {
    createForImport: opts.createForImport ?? vi.fn().mockResolvedValue({ id: "cot-1" }),
  } as unknown as CotisantsService;
  const resolver = {
    resolveOrCreate:
      opts.resolveOrCreate ??
      vi.fn().mockResolvedValue({ kind: "created", student: { id: "fresh-1" } }),
  } as unknown as StudentResolverService;
  const service = new CotisationImportService(db, resolver, cotisants, {
    record: vi.fn(),
  } as unknown as AuditService);
  const commitRow = (r: CotisationImportRow) =>
    (
      service as unknown as {
        commitRow(
          r: CotisationImportRow,
          i: CotisationImport,
          a: AuthenticatedUser,
        ): Promise<string>;
      }
    ).commitRow(r, IMPORT, actor);
  return { commitRow, updates, cotisants, resolver };
}

describe("commitRow", () => {
  it("records an attached row as the day the sheet says, not today", () => {
    const createForImport = vi.fn().mockResolvedValue({ id: "cot-1" });
    const { commitRow, updates } = build({
      createForImport: createForImport as unknown as CotisantsService["createForImport"],
    });

    return commitRow(row()).then((outcome) => {
      expect(outcome).toBe("imported");
      expect(createForImport).toHaveBeenCalledWith(
        expect.objectContaining({
          studentId: "student-1",
          mandateYear: "2026-2027",
          paidAt: paidAtFor("2026-09-05"),
          paymentMethod: "ESPECES",
          cotisationType: "DEMI",
          recordedBy: "bdi-user",
        }),
      );
      expect(updates.at(-1)).toMatchObject({ outcome: "IMPORTED", cotisantId: "cot-1" });
    });
  });

  it("creates a ghost without ever matching on the name again", async () => {
    const resolveOrCreate = vi
      .fn()
      .mockResolvedValue({ kind: "created", student: { id: "fresh-1" } });
    const createForImport = vi.fn().mockResolvedValue({ id: "cot-2" });
    const { commitRow } = build({
      resolveOrCreate: resolveOrCreate as unknown as StudentResolverService["resolveOrCreate"],
      createForImport: createForImport as unknown as CotisantsService["createForImport"],
    });

    await commitRow(row({ decision: "CREATE", decidedStudentId: null }));

    // The human already decided this is nobody we have. Leaving name matching on
    // would return `ambiguous` for every namesake and stall the commit on a
    // question that has already been answered.
    expect(resolveOrCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        allowNameMatch: false,
        createdVia: "IMPORT",
        firstName: "Nils",
        lastName: "PETEIL",
        promotion: "5A",
        schoolEmail: null,
      }),
    );
    expect(createForImport).toHaveBeenCalledWith(expect.objectContaining({ studentId: "fresh-1" }));
  });

  it("skips without touching the treasury", async () => {
    const createForImport = vi.fn();
    const { commitRow, updates } = build({
      createForImport: createForImport as unknown as CotisantsService["createForImport"],
    });
    expect(await commitRow(row({ decision: "SKIP" }))).toBe("skipped");
    expect(createForImport).not.toHaveBeenCalled();
    expect(updates.at(-1)).toMatchObject({ outcome: "SKIPPED" });
  });

  it("fails a dated-less row instead of posting it to today", async () => {
    const createForImport = vi.fn();
    const { commitRow, updates } = build({
      createForImport: createForImport as unknown as CotisantsService["createForImport"],
    });
    expect(await commitRow(row({ paidOn: null }))).toBe("failed");
    expect(createForImport).not.toHaveBeenCalled();
    expect(updates.at(-1)).toMatchObject({ outcome: "FAILED" });
  });

  it("fails a row with no payment method instead of stranding the money", async () => {
    const createForImport = vi.fn();
    const { commitRow } = build({
      createForImport: createForImport as unknown as CotisantsService["createForImport"],
    });
    expect(await commitRow(row({ paymentMethod: null }))).toBe("failed");
    expect(createForImport).not.toHaveBeenCalled();
  });

  it("reports an already-recorded cotisation as a duplicate, not a crash", async () => {
    // This is what makes re-running a partially committed import safe.
    const createForImport = vi.fn().mockRejectedValue({ code: "23505" });
    const { commitRow, updates } = build({
      createForImport: createForImport as unknown as CotisantsService["createForImport"],
    });
    expect(await commitRow(row())).toBe("duplicates");
    expect(updates.at(-1)).toMatchObject({ outcome: "DUPLICATE" });
  });

  it("keeps a failure on its own row so the rest of the run survives", async () => {
    const createForImport = vi.fn().mockRejectedValue(new Error("treasury exploded"));
    const { commitRow, updates } = build({
      createForImport: createForImport as unknown as CotisantsService["createForImport"],
    });
    expect(await commitRow(row())).toBe("failed");
    expect(updates.at(-1)).toMatchObject({
      outcome: "FAILED",
      error: expect.stringContaining("treasury exploded"),
    });
  });

  it("fails rather than guessing when the chosen student has gone", async () => {
    const createForImport = vi.fn();
    const { commitRow } = build({
      studentRows: [],
      createForImport: createForImport as unknown as CotisantsService["createForImport"],
    });
    expect(await commitRow(row())).toBe("failed");
    expect(createForImport).not.toHaveBeenCalled();
  });
});
