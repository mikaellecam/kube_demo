import { describe, expect, it } from "vitest";
import { refusalMessage } from "./inventory-reservations.service";

const start = new Date("2026-11-12T18:00:00Z");
const end = new Date("2026-11-13T04:00:00Z");

describe("refusalMessage", () => {
  it("names the holder, their pôle and the event, so the two can arrange it", () => {
    expect(
      refusalMessage("Enceinte JBL", 1, start, end, {
        quantity: 4,
        holderName: "Jean Dupont",
        poleName: "BDS",
        eventTitle: "Tournoi inter-INSA",
        note: null,
      }),
    ).toBe(
      "Plus que 1 « Enceinte JBL » disponible(s) du 12/11 au 13/11. 4 réservé(s) par Jean Dupont (BDS) pour Tournoi inter-INSA. Rapproche-toi de Jean Dupont pour t'arranger.",
    );
  });

  it("says none is left, and falls back to the note without an event", () => {
    const msg = refusalMessage("Gobelets", 0, start, end, {
      quantity: 200,
      holderName: null,
      poleName: null,
      eventTitle: null,
      note: "Soirée d'intégration",
    });
    expect(msg).toContain("Plus aucun « Gobelets » disponible du 12/11 au 13/11.");
    expect(msg).toContain("200 réservé(s) par un membre pour Soirée d'intégration.");
  });

  it("never carries an em or en dash (user-facing copy)", () => {
    const msg = refusalMessage("X", 0, start, end, null);
    expect(msg).not.toMatch(/[—–]/);
  });
});
