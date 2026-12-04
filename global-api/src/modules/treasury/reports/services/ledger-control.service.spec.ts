import { describe, expect, it } from "vitest";
import { LedgerControlService } from "./ledger-control.service";
import type { Database } from "@common/database/database.module";
import type { TreasuryScope } from "@modules/treasury/scope";

const BOOKS = "umbrella-org" as TreasuryScope;

/**
 * `compute` issues four selects in a fixed order: the ledger split, the bank
 * movements, the bank opening balance, then the caisse. The double hands back
 * one queued row per select and refuses a fifth, so a query added without a
 * fixture fails loudly rather than reading someone else's numbers.
 *
 * Only the third call ends in `.limit()`; the other three are awaited straight
 * off the `where()`, so the chain is thenable.
 */
const dbQueue = (rows: unknown[]): Database => {
  const queue = [...rows];
  const next = () => {
    if (queue.length === 0) throw new Error("unexpected query: no fixture left");
    const row = queue.shift();
    // `null` is "this query matched nothing", which is a different fixture from
    // "a row of zeroes": an unconfigured opening balance has to reach the
    // service as an absent row or the test proves nothing.
    return Promise.resolve(row === null ? [] : [row]);
  };
  const chain: Record<string, unknown> = {
    select: () => chain,
    from: () => chain,
    limit: () => next(),
    where: () => ({ ...chain, then: (r: (v: unknown) => void) => next().then(r) }),
  };
  return chain as unknown as Database;
};

/**
 * @param ledger  compta détaillée split by side
 * @param bank    signed sum of the statement lines, and the account's opening
 * @param cash    caisse net, and the part of it that went to or from the bank
 */
const control = (
  ledger: { banque: string; caisse: string },
  bank: { net: string; opening: string | null },
  cash: { net: string; transferts: string },
) =>
  new LedgerControlService(
    dbQueue([
      ledger,
      { net: bank.net },
      bank.opening === null ? null : { opening: bank.opening },
      cash,
    ]),
  ).compute("2026-09-30", BOOKS);

describe("ledger control", () => {
  it("squares when every line landed where its payment method says", async () => {
    // 900 by transfer and SumUp, 300 in cash, and both containers agree.
    const r = await control(
      { banque: "900.00", caisse: "300.00" },
      { net: "400.00", opening: "500.00" },
      { net: "300.00", transferts: "0" },
    );
    expect(r.banque.ecart).toBe("0.00");
    expect(r.caisse.ecart).toBe("0.00");
    expect(r.total.ecart).toBe("0.00");
    expect(r.total.compta).toBe("1200.00");
    expect(r.total.reel).toBe("1200.00");
  });

  it("stays square after cash is deposited at the bank", async () => {
    // Same books, then 200 EUR of the cash is walked to the LCL counter. No
    // ledger line: the caisse drops 200, the statement gains 200. This is the
    // case the whole `transferts` column exists for, and the case a naive
    // compta-versus-bank check gets wrong on both sides at once.
    const r = await control(
      { banque: "900.00", caisse: "300.00" },
      { net: "600.00", opening: "500.00" },
      { net: "100.00", transferts: "200.00" },
    );
    expect(r.banque.reel).toBe("1100.00");
    expect(r.caisse.reel).toBe("100.00");
    expect(r.banque.ecart).toBe("0.00");
    expect(r.caisse.ecart).toBe("0.00");
    expect(r.total.ecart).toBe("0.00");
  });

  it("stays square when the deposit has a ledger line of its own", async () => {
    // The same 200 EUR walked to the counter, recorded since 0106 as a
    // DEPOT_ESPECES line instead of a bare caisse movement. The ledger now
    // carries the transfer on both sides (+200 banque, -200 caisse), so
    // `transferts` must be 0 for it: the service scopes that column to
    // movements with no ledger line, and double-correcting here would invent an
    // écart of 400 on each side.
    const r = await control(
      { banque: "1100.00", caisse: "100.00" },
      { net: "600.00", opening: "500.00" },
      { net: "100.00", transferts: "0" },
    );
    expect(r.banque.ecart).toBe("0.00");
    expect(r.caisse.ecart).toBe("0.00");
    expect(r.total.ecart).toBe("0.00");
    // Unchanged by the transfer: the same euros, in a different container.
    expect(r.total.compta).toBe("1200.00");
  });

  it("puts a hand-typed caisse movement on the caisse side only", async () => {
    // Somebody recorded 40 EUR straight into the register with no ledger line.
    // Finding that is the point of splitting the écart in two: on the total
    // alone it is 40 EUR hiding in a month of rows.
    const r = await control(
      { banque: "900.00", caisse: "300.00" },
      { net: "400.00", opening: "500.00" },
      { net: "340.00", transferts: "0" },
    );
    expect(r.caisse.ecart).toBe("-40.00");
    expect(r.banque.ecart).toBe("0.00");
    expect(r.total.ecart).toBe("-40.00");
  });

  it("shows an unconfigured opening balance as a gap, never as zero", async () => {
    const r = await control(
      { banque: "900.00", caisse: "0" },
      { net: "400.00", opening: null },
      { net: "0", transferts: "0" },
    );
    expect(r.banque.reel).toBe("400.00");
    expect(r.banque.ecart).toBe("500.00");
  });

  it("never renders a square side as minus zero", async () => {
    const r = await control(
      { banque: "0", caisse: "0" },
      { net: "0", opening: "0" },
      { net: "0", transferts: "0" },
    );
    expect(r.total.ecart).toBe("0.00");
    expect(r.total.ecart.startsWith("-")).toBe(false);
  });
});
