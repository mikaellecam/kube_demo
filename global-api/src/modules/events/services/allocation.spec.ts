import { describe, expect, it } from "vitest";
import { allocate, promote, type AllocatableRegistration } from "./allocation";

/** Build a registration `n` minutes after a fixed epoch. */
function reg(id: string, minute: number, status = "REGISTERED"): AllocatableRegistration {
  return { id, registeredAt: new Date(Date.UTC(2026, 0, 1, 12, minute, 0)), status };
}

describe("allocate (sealed FCFS)", () => {
  it("fills spots in registration order; the rest go to the waitlist", () => {
    const regs = [reg("a", 0), reg("b", 1), reg("c", 2), reg("d", 3)];
    const { confirmed, waitlisted } = allocate(regs, 2);
    expect(confirmed).toEqual(["a", "b"]);
    expect(waitlisted).toEqual(["c", "d"]);
  });

  it("ignores input order — orders strictly by registeredAt", () => {
    const regs = [reg("c", 2), reg("a", 0), reg("d", 3), reg("b", 1)];
    const { confirmed, waitlisted } = allocate(regs, 2);
    expect(confirmed).toEqual(["a", "b"]);
    expect(waitlisted).toEqual(["c", "d"]);
  });

  it("breaks equal timestamps deterministically by id", () => {
    const regs = [reg("z", 0), reg("a", 0), reg("m", 0)];
    const { confirmed, waitlisted } = allocate(regs, 2);
    expect(confirmed).toEqual(["a", "m"]);
    expect(waitlisted).toEqual(["z"]);
  });

  it("excludes CANCELLED and REJECTED registrations from allocation", () => {
    const regs = [
      reg("a", 0),
      reg("b", 1, "CANCELLED"),
      reg("c", 2, "REJECTED"),
      reg("d", 3),
      reg("e", 4),
    ];
    const { confirmed, waitlisted } = allocate(regs, 2);
    expect(confirmed).toEqual(["a", "d"]);
    expect(waitlisted).toEqual(["e"]);
  });

  it("confirms everyone when capacity ≥ active count", () => {
    const regs = [reg("a", 0), reg("b", 1)];
    const { confirmed, waitlisted } = allocate(regs, 10);
    expect(confirmed).toEqual(["a", "b"]);
    expect(waitlisted).toEqual([]);
  });

  it("waitlists everyone when capacity is 0", () => {
    const regs = [reg("a", 0), reg("b", 1)];
    const { confirmed, waitlisted } = allocate(regs, 0);
    expect(confirmed).toEqual([]);
    expect(waitlisted).toEqual(["a", "b"]);
  });

  it("handles an empty registration list", () => {
    expect(allocate([], 5)).toEqual({ confirmed: [], waitlisted: [] });
  });

  it("already-CONFIRMED / WAITLISTED rows still take part (re-publish safety)", () => {
    const regs = [reg("a", 0, "CONFIRMED"), reg("b", 1, "WAITLISTED"), reg("c", 2)];
    const { confirmed, waitlisted } = allocate(regs, 2);
    expect(confirmed).toEqual(["a", "b"]);
    expect(waitlisted).toEqual(["c"]);
  });
});

describe("promote (waitlist after publication)", () => {
  const ids = (rs: AllocatableRegistration[]) => rs.map((r) => r.id);

  it("gives each freed spot to the head of the waitlist, in FCFS order", () => {
    const regs = [
      reg("a", 0, "CONFIRMED"),
      reg("b", 1, "CANCELLED"),
      reg("w2", 5, "WAITLISTED"),
      reg("w1", 3, "WAITLISTED"),
      reg("w3", 7, "WAITLISTED"),
    ];
    expect(ids(promote(regs, 3))).toEqual(["w1", "w2"]);
  });

  it("promotes nobody while the confirmed list is full", () => {
    const regs = [reg("a", 0, "CONFIRMED"), reg("b", 1, "CONFIRMED"), reg("w", 2, "WAITLISTED")];
    expect(promote(regs, 2)).toEqual([]);
  });

  it("never demotes when capacity dropped below the confirmed count", () => {
    const regs = [reg("a", 0, "CONFIRMED"), reg("b", 1, "CONFIRMED"), reg("w", 2, "WAITLISTED")];
    expect(promote(regs, 1)).toEqual([]);
  });

  it("only draws from WAITLISTED: excluded and cancelled students stay out", () => {
    const regs = [reg("x", 0, "REJECTED"), reg("c", 1, "CANCELLED"), reg("w", 2, "WAITLISTED")];
    expect(ids(promote(regs, 2))).toEqual(["w"]);
  });
});
