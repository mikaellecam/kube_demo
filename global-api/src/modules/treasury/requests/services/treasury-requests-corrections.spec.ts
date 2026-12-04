import { describe, expect, it } from "vitest";
import { PaymentMethod } from "@modules/treasury/transactions/dto/transaction.dto";
import { TreasuryRequestsService } from "./treasury-requests.service";
import type { ApproveTreasuryRequestDto } from "../dto/treasury-request.dto";

/**
 * The treasurer's corrections are merged into the approval UPDATE, so a missing
 * key must mean "leave it" and never "blank it" — this runs on a declaration the
 * club already filed, and a silent blanking would reach the ledger.
 *
 * No database double: `corrections` is pure, and building one would test Drizzle
 * rather than the merge rule.
 */
const corrections = (patch: ApproveTreasuryRequestDto) =>
  (
    TreasuryRequestsService.prototype as unknown as {
      corrections: (p: ApproveTreasuryRequestDto) => Record<string, unknown>;
    }
  ).corrections(patch);

describe("TreasuryRequestsService.corrections", () => {
  it("touches nothing when the treasurer validates as filed", () => {
    expect(corrections({})).toEqual({});
  });

  it("keeps only the fields actually sent", () => {
    expect(corrections({ amount: 12.5 })).toEqual({ amount: "12.50" });
  });

  it("clears the entity on an explicit null but not on an omission", () => {
    expect(corrections({ spendingEntityId: null })).toEqual({ spendingEntityId: null });
    expect(corrections({ label: "Sponsor" })).toEqual({ label: "Sponsor" });
  });

  it("stores an emptied description as null rather than an empty string", () => {
    expect(corrections({ description: "" })).toEqual({ description: null });
  });

  it("carries the remaining corrections through", () => {
    expect(
      corrections({ occurredOn: "2026-09-01", paymentMethod: PaymentMethod.VIREMENT }),
    ).toEqual({ occurredOn: "2026-09-01", paymentMethod: "VIREMENT" });
  });
});
