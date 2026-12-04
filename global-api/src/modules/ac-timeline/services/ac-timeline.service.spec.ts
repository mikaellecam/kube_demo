import { describe, expect, it } from "vitest";
import type { AuthenticatedUser } from "@common/auth/types";
import type { AcAssembliesService } from "@modules/documents/services/ac-assemblies.service";
import type { EventsService } from "@modules/events/services/events.service";
import type { AcAssemblyDto } from "@modules/documents/dto/ac-assembly.dto";
import { AcTimelineService } from "./ac-timeline.service";

const ORG = "org-1";
const USER = { sub: "u1" } as unknown as AuthenticatedUser;

const meeting = (over: Partial<AcAssemblyDto>): AcAssemblyDto =>
  ({
    id: "a1",
    orgId: ORG,
    kind: "AGO",
    heldOn: "2027-03-12",
    startTime: null,
    endTime: null,
    location: null,
    poleId: null,
    poleName: null,
    title: null,
    mandateId: null,
    mandateYear: null,
    notes: null,
    quorumNumerator: null,
    quorumDenominator: null,
    documentCount: 0,
    createdAt: new Date(0),
    ...over,
  }) as AcAssemblyDto;

const event = (over: Record<string, unknown>) => ({
  id: "e1",
  title: "Gala",
  startsAt: new Date("2027-03-12T17:00:00Z"),
  location: null,
  moderationStatus: "APPROVED",
  registrationMode: "OPEN",
  ...over,
});

const build = (opts: {
  meetings?: AcAssemblyDto[];
  events?: Record<string, unknown>[];
  seenOrgIds?: string[];
}) => {
  const assemblies = {
    list: () => Promise.resolve(opts.meetings ?? []),
  } as unknown as AcAssembliesService;
  const events = {
    listMine: (query: { ownerOrgId?: string }) => {
      opts.seenOrgIds?.push(query.ownerOrgId ?? "");
      return Promise.resolve({ data: opts.events ?? [] });
    },
  } as unknown as EventsService;
  return new AcTimelineService(assemblies, events);
};

describe("AcTimelineService", () => {
  it("interleaves meetings and events by day, not by source", async () => {
    const service = build({
      meetings: [
        meeting({ id: "a1", heldOn: "2027-03-01", title: "CA" }),
        meeting({ id: "a2", heldOn: "2027-03-20", title: "AGO" }),
      ],
      events: [event({ id: "e1", startsAt: new Date("2027-03-10T17:00:00Z") })],
    });
    const items = await service.list(ORG, {}, USER);
    expect(items.map((i) => i.id)).toEqual(["a1", "e1", "a2"]);
  });

  it("orders by time within a day, with an untimed meeting first", async () => {
    const service = build({
      meetings: [
        meeting({ id: "late", heldOn: "2027-03-12", startTime: "20:00:00" }),
        meeting({ id: "untimed", heldOn: "2027-03-12", startTime: null }),
      ],
      events: [event({ id: "evening", startsAt: new Date("2027-03-12T17:00:00Z") })],
    });
    const items = await service.list(ORG, {}, USER);
    // 17:00Z is 18:00 Paris in March (CEST), so between the untimed one and 20:00.
    expect(items.map((i) => i.id)).toEqual(["untimed", "evening", "late"]);
  });

  /**
   * The assertion that fails if the Paris conversion is "simplified" to
   * toISOString(). A 23:30Z event in January is half past midnight the NEXT day
   * on campus, and putting it on the previous day moves it across a month
   * boundary in the UI.
   */
  it("places a late event on the Paris day, not the UTC day", async () => {
    const service = build({
      events: [event({ id: "e1", startsAt: new Date("2027-01-12T23:30:00Z") })],
    });
    const [item] = await service.list(ORG, {}, USER);
    expect(item.day).toBe("2027-01-13");
    expect(item.time).toBe("00:30");
  });

  it("trims a meeting's stored HH:MM:SS down to HH:MM", async () => {
    const service = build({
      meetings: [meeting({ startTime: "18:30:00" })],
    });
    expect((await service.list(ORG, {}, USER))[0].time).toBe("18:30");
  });

  it("only ever asks the events module for this org", async () => {
    const seenOrgIds: string[] = [];
    const service = build({ seenOrgIds, events: [event({})] });
    await service.list(ORG, {}, USER);
    expect(seenOrgIds).toEqual([ORG]);
  });

  it("carries the fields each side owns, and nulls the other side's", async () => {
    const service = build({
      meetings: [meeting({ id: "a1", documentCount: 4, kind: "CA", poleName: null })],
      events: [event({ id: "e1", moderationStatus: "PENDING" })],
    });
    const items = await service.list(ORG, {}, USER);
    const m = items.find((i) => i.source === "MEETING")!;
    const e = items.find((i) => i.source === "EVENT")!;
    expect(m).toMatchObject({ kind: "CA", documentCount: 4, moderationStatus: null });
    expect(e).toMatchObject({ moderationStatus: "PENDING", kind: null, documentCount: null });
  });

  it("reports whether a meeting carries a quorum rule without computing it", async () => {
    const service = build({
      meetings: [
        meeting({ id: "withRule", quorumNumerator: 1, quorumDenominator: 2 }),
        meeting({ id: "without", heldOn: "2027-04-01" }),
      ],
    });
    const items = await service.list(ORG, {}, USER);
    expect(items.find((i) => i.id === "withRule")?.hasQuorumRule).toBe(true);
    expect(items.find((i) => i.id === "without")?.hasQuorumRule).toBe(false);
  });

  it("falls back to the kind when a meeting has no title", async () => {
    const service = build({ meetings: [meeting({ title: null, kind: "BUREAU" })] });
    expect((await service.list(ORG, {}, USER))[0].title).toBe("BUREAU");
  });

  describe("source filter", () => {
    it("returns meetings only, and never asks the events module", async () => {
      const seenOrgIds: string[] = [];
      const service = build({ seenOrgIds, meetings: [meeting({})], events: [event({})] });
      const items = await service.list(ORG, { source: "MEETING" }, USER);
      expect(items.every((i) => i.source === "MEETING")).toBe(true);
      expect(seenOrgIds).toEqual([]);
    });

    it("returns events only", async () => {
      const service = build({ meetings: [meeting({})], events: [event({})] });
      const items = await service.list(ORG, { source: "EVENT" }, USER);
      expect(items.every((i) => i.source === "EVENT")).toBe(true);
    });
  });
});
