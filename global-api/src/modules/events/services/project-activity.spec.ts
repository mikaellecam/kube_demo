import { describe, expect, it } from "vitest";
import { feedChanges, fieldChanges, peopleChange } from "./project-activity";

describe("project activity changes", () => {
  const before = {
    title: "Gala",
    status: "PREPARATION",
    startsAt: new Date("2027-03-01T16:00:00Z"),
    endsAt: null as Date | null,
    labels: ["Lieu"],
  };

  it("logs only what really changed, the whole form being sent on every save", () => {
    const patch = {
      title: "Gala",
      status: "READY",
      startsAt: new Date("2027-03-01T16:00:00Z"),
      endsAt: null,
      labels: ["Lieu"],
    };
    expect(
      fieldChanges(before, patch, ["title", "status", "startsAt", "endsAt", "labels"]),
    ).toEqual({ status: { old: "PREPARATION", new: "READY" } });
  });

  it("logs dates as ISO strings and arrays by content", () => {
    const patch = { startsAt: new Date("2027-03-02T16:00:00Z"), labels: ["Lieu", "Sono"] };
    expect(fieldChanges(before, patch, ["startsAt", "labels"])).toEqual({
      startsAt: { old: "2027-03-01T16:00:00.000Z", new: "2027-03-02T16:00:00.000Z" },
      labels: { old: ["Lieu"], new: ["Lieu", "Sono"] },
    });
  });

  it("ignores fields the patch leaves out", () => {
    expect(fieldChanges(before, {}, ["title", "status"])).toEqual({});
  });

  it("names who joined and left, and nothing when nobody moved", () => {
    const names = new Map([
      ["a", "Ana Martin"],
      ["b", "Bob Durand"],
    ]);
    expect(peopleChange(["a"], ["b"], names)).toEqual({
      added: ["Ana Martin"],
      removed: ["Bob Durand"],
    });
    expect(peopleChange([], [], names)).toBeNull();
  });

  it("reads rows written before the feed existed without dumping their body", () => {
    // @Audit stored the raw form: plain values, no { old, new }.
    expect(
      feedChanges("UPDATE", { title: "Gala", status: "READY", responsableIds: ["a"] }),
    ).toBeNull();
    expect(feedChanges("CREATE", { id: "p1", title: "Gala", status: "PREPARATION" })).toEqual({
      title: "Gala",
    });
    expect(feedChanges("UPDATE", { status: { old: "TODO", new: "DONE" } })).toEqual({
      status: { old: "TODO", new: "DONE" },
    });
    expect(feedChanges("UPDATE", { restored: true })).toEqual({ restored: true });
    expect(feedChanges("CREATE", { title: "CR", written: true })).toEqual({
      title: "CR",
      written: true,
    });
    expect(feedChanges("DELETE", null)).toBeNull();
  });
});
