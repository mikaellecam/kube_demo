import { describe, expect, it } from "vitest";
import { BadRequestException } from "@nestjs/common";
import { isOfferLive, normalizePartnerOffers, parisToday } from "./partner-offers";

describe("normalizePartnerOffers", () => {
  it("keeps an offer and assigns it a stable id", () => {
    const [offer] = normalizePartnerOffers([{ label: "-15% en magasin", code: "BDE15" }]);
    expect(offer.label).toBe("-15% en magasin");
    expect(offer.code).toBe("BDE15");
    expect(offer.id).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("preserves an id the dashboard sent back, so reordering does not churn", () => {
    const id = "11111111-1111-4111-8111-111111111111";
    expect(normalizePartnerOffers([{ id, label: "Offre" }])[0].id).toBe(id);
  });

  it("re-issues a duplicated id rather than letting two offers collide", () => {
    const id = "11111111-1111-4111-8111-111111111111";
    const out = normalizePartnerOffers([
      { id, label: "A" },
      { id, label: "B" },
    ]);
    expect(out[0].id).toBe(id);
    expect(out[1].id).not.toBe(id);
  });

  it("normalises a blank or missing code to null, not an empty string", () => {
    expect(normalizePartnerOffers([{ label: "Sur présentation de la carte" }])[0].code).toBeNull();
    expect(normalizePartnerOffers([{ label: "A", code: "   " }])[0].code).toBeNull();
  });

  it("drops an offer with no label", () => {
    expect(normalizePartnerOffers([{ code: "BDE15" }, { label: "  " }])).toEqual([]);
  });

  it("returns an empty array for anything that is not an array", () => {
    expect(normalizePartnerOffers(null)).toEqual([]);
    expect(normalizePartnerOffers("BDE15")).toEqual([]);
  });

  it("refuses a window that ends before it starts", () => {
    expect(() =>
      normalizePartnerOffers([{ label: "A", startsAt: "2026-07-01", endsAt: "2026-06-30" }]),
    ).toThrow(BadRequestException);
  });

  it("refuses a date that is not a calendar day", () => {
    expect(() => normalizePartnerOffers([{ label: "A", endsAt: "30/06/2026" }])).toThrow(
      BadRequestException,
    );
    expect(() => normalizePartnerOffers([{ label: "A", endsAt: "2026-13-01" }])).toThrow(
      BadRequestException,
    );
  });

  it("refuses more offers than the cap", () => {
    const many = Array.from({ length: 11 }, (_, i) => ({ label: `Offre ${i}` }));
    expect(() => normalizePartnerOffers(many)).toThrow(BadRequestException);
  });
});

describe("isOfferLive", () => {
  const base = { id: "x", label: "A", code: null };

  it("runs forever when it carries no window", () => {
    expect(isOfferLive(base, "2026-09-12")).toBe(true);
  });

  // Both bounds inclusive: an offer "valable jusqu'au 30 juin" is still valid on
  // the 30th. Getting this wrong ends every offer a day early.
  it.each([
    ["2026-06-30", "2026-06-30", true],
    ["2026-06-30", "2026-07-01", false],
    ["2026-09-01", "2026-09-01", true],
    ["2026-09-01", "2026-08-31", false],
  ])("endsAt/startsAt %s against today %s", (bound, today, expected) => {
    const key = bound === "2026-09-01" ? "startsAt" : "endsAt";
    expect(isOfferLive({ ...base, [key]: bound }, today)).toBe(expected);
  });
});

describe("parisToday", () => {
  it("formats as YYYY-MM-DD so plain string comparison orders dates correctly", () => {
    expect(parisToday(new Date("2026-06-30T22:00:00Z"))).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  // 23:30 UTC on 30 June is already 1 July in Paris. Using UTC here would keep an
  // expired offer alive for two extra hours every night.
  it("resolves the day in Europe/Paris, not UTC", () => {
    expect(parisToday(new Date("2026-06-30T23:30:00Z"))).toBe("2026-07-01");
  });
});
