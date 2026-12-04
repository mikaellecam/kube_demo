import { describe, expect, it, vi } from "vitest";
import { Readable } from "node:stream";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { BadRequestException, ServiceUnavailableException } from "@nestjs/common";
import { bdeScope } from "@modules/treasury/scope";
import { BilanMailService, monthRange } from "./bilan-mail.service";

const ORGS: Record<
  string,
  { id: string; name: string; type: string; contactEmail: string | null }
> = {
  a: { id: "a", name: "Club Alpha", type: "CLUB", contactEmail: "alpha@x.fr" },
  b: { id: "b", name: "Club Beta", type: "CLUB", contactEmail: null },
  c: { id: "c", name: "Asso Gamma", type: "ASSOCIATION", contactEmail: "gamma@x.fr" },
  u: { id: "u", name: "BDE", type: "UMBRELLA", contactEmail: "bde@x.fr" },
};

function build({ configured = true, failFor = "" } = {}) {
  const sent: { to: string; subject: string; text: string; attachments?: unknown[] }[] = [];
  const mail = {
    isConfigured: configured,
    send: vi.fn((m: (typeof sent)[number]) => {
      if (m.to === failFor) return Promise.reject(new Error("smtp down"));
      sent.push(m);
      return Promise.resolve();
    }),
  };
  const orgs = {
    findById: vi.fn((id: string) =>
      ORGS[id] ? Promise.resolve(ORGS[id]) : Promise.reject(new Error("not found")),
    ),
  };
  const statement = { compute: vi.fn((q: unknown) => Promise.resolve({ q })) };
  const exporter = {
    toPdf: vi.fn(() =>
      Promise.resolve({ filename: "releve-x.pdf", stream: Readable.from(Buffer.from("%PDF")) }),
    ),
  };
  const service = new BilanMailService(
    orgs as never,
    statement as never,
    exporter as never,
    mail as never,
  );
  return { service, sent, statement };
}

const BOOKS = bdeScope("umbrella");
const dto = (orgIds: string[]) => ({
  month: "2026-10",
  subject: "Bilan {club}",
  body: "Bonjour {club}, voici le bilan.",
  orgIds,
});

describe("BilanMailService", () => {
  it("sends to every reachable org, skips the ones with no address, keeps going past a failure", async () => {
    const { service, sent, statement } = build({ failFor: "alpha@x.fr" });
    const res = await service.send(dto(["a", "b", "c"]), BOOKS);

    expect(res).toEqual({
      month: "2026-10",
      results: [
        { orgId: "a", orgName: "Club Alpha", status: "failed" },
        { orgId: "b", orgName: "Club Beta", status: "no_email" },
        { orgId: "c", orgName: "Asso Gamma", status: "sent" },
      ],
    });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      to: "gamma@x.fr",
      subject: "Bilan Asso Gamma",
      text: "Bonjour Asso Gamma, voici le bilan.",
      attachments: [{ filename: "releve-x-2026-10.pdf", content: Buffer.from("%PDF") }],
    });
    expect(statement.compute).toHaveBeenCalledWith(
      { orgId: "c", from: "2026-10-01", to: "2026-10-31" },
      BOOKS,
    );
  });

  it("refuses a selection holding a non-A&C or unknown org before mailing anyone", async () => {
    for (const bad of ["u", "zzz"]) {
      const { service, sent } = build();
      await expect(service.send(dto(["a", bad]), BOOKS)).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(sent).toHaveLength(0);
    }
  });

  it("answers 503 when SMTP is not configured", async () => {
    const { service } = build({ configured: false });
    await expect(service.send(dto(["a"]), BOOKS)).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
  });
});

describe("monthRange", () => {
  it("covers the whole calendar month, leap years included", () => {
    expect(monthRange("2026-10")).toEqual({ from: "2026-10-01", to: "2026-10-31" });
    expect(monthRange("2028-02")).toEqual({ from: "2028-02-01", to: "2028-02-29" });
    expect(monthRange("2026-12")).toEqual({ from: "2026-12-01", to: "2026-12-31" });
  });
});

describe("POST treasury/reports/bilan/mail", () => {
  // The class only admits BDI and BDE staff; without the WRITE grant any
  // treasury READ holder could mail every club in the BDE's name.
  it("stays behind treasury WRITE", () => {
    const src = readFileSync(join(__dirname, "../controllers/reports.controller.ts"), "utf8");
    expect(src).toMatch(
      /@Post\("bilan\/mail"\)\n\s*@RequireGrant\("treasury", GrantLevel\.WRITE\)/,
    );
  });
});
