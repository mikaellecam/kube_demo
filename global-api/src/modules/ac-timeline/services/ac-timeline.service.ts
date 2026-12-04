import { Injectable } from "@nestjs/common";
import type { AuthenticatedUser } from "@common/auth/types";
import { AcAssembliesService } from "@modules/documents/services/ac-assemblies.service";
import { EventsService } from "@modules/events/services/events.service";
import type { AcAssemblyDto } from "@modules/documents/dto/ac-assembly.dto";
import type { TimelineItemDto, TimelineQueryDto } from "../dto/timeline.dto";

/** Enough headroom for an org's whole history; the DTO cap is 500. */
const EVENT_PAGE_SIZE = 500;

/**
 * One spine showing an org's internal meetings next to its own platform events.
 *
 * This service owns no table and issues no query of its own: meetings come from
 * `AcAssembliesService`, events from `EventsService`. That is what keeps rule #1
 * intact (only the owning module touches `events`) and it is why the merge lives
 * in its own module rather than inside `documents`. If the events module ever
 * needs to read meetings, it must go through the event emitter, never an import,
 * or the cycle appears from the other side.
 *
 * The merge is done in TypeScript rather than as a SQL UNION. An org has tens of
 * these per year, the two tables have nothing in common structurally, and a
 * hand-written union across them would be unreadable for no measurable gain.
 */
@Injectable()
export class AcTimelineService {
  constructor(
    private readonly assemblies: AcAssembliesService,
    private readonly events: EventsService,
  ) {}

  async list(
    orgId: string,
    query: TimelineQueryDto,
    user: AuthenticatedUser,
  ): Promise<TimelineItemDto[]> {
    const wantMeetings = query.source !== "EVENT";
    const wantEvents = query.source !== "MEETING";

    const meetings = wantMeetings ? await this.assemblies.list(orgId) : [];
    const eventPage = wantEvents
      ? await this.events.listMine({ ownerOrgId: orgId, limit: EVENT_PAGE_SIZE }, user)
      : { data: [] };

    const items = [
      ...meetings.map((m) => this.fromMeeting(m)),
      ...eventPage.data.map(this.fromEvent),
    ];

    // Plain string compare: `day` is already YYYY-MM-DD and `time` HH:MM, both
    // fixed width, so lexical order is chronological order. An untimed item
    // sorts first within its day, which is what "we met that day, time not
    // recorded" should look like.
    return items.sort((a, b) =>
      `${a.day} ${a.time ?? ""}`.localeCompare(`${b.day} ${b.time ?? ""}`),
    );
  }

  /**
   * Deliberately no quorum here, only whether the meeting has a rule at all.
   *
   * Computing it needs the meeting's roster, and doing that per card is one
   * roster join per meeting on a page that lists a whole year of them. The
   * verdict lives on the detail page, where exactly one is needed. If a badge on
   * the spine is ever wanted, batch it, do not loop.
   */
  private fromMeeting(m: AcAssemblyDto): TimelineItemDto {
    return {
      source: "MEETING",
      id: m.id,
      title: m.title ?? m.kind,
      day: m.heldOn,
      time: m.startTime ? m.startTime.slice(0, 5) : null,
      location: m.location,
      kind: m.kind,
      poleName: m.poleName,
      documentCount: m.documentCount,
      hasQuorumRule: m.quorumNumerator !== null && m.quorumDenominator !== null,
      moderationStatus: null,
      registrationMode: null,
    };
  }

  private fromEvent(e: {
    id: string;
    title: string;
    startsAt: Date;
    location: string | null;
    moderationStatus: string;
    registrationMode: string;
  }): TimelineItemDto {
    const { day, time } = splitParis(e.startsAt);
    return {
      source: "EVENT",
      id: e.id,
      title: e.title,
      day,
      time,
      location: e.location,
      kind: null,
      poleName: null,
      documentCount: null,
      hasQuorumRule: false,
      moderationStatus: e.moderationStatus,
      registrationMode: e.registrationMode,
    };
  }
}

/**
 * An event's instant, read as the campus reads it.
 *
 * `sv-SE` formats as "2027-03-12 18:30:00", which is sortable and sliceable with
 * no date library. Doing this with `toISOString()` instead would put a 00h30
 * Paris event on the previous day for half the year, and reordering the spine by
 * `Date.getTime()` would sort a meeting's wall clock against an event's instant
 * using whatever timezone the server happens to run in.
 *
 * ponytail: Europe/Paris is hardcoded. The whole platform is one campus.
 */
function splitParis(at: Date): { day: string; time: string } {
  const [day, hms] = at.toLocaleString("sv-SE", { timeZone: "Europe/Paris" }).split(" ");
  return { day, time: hms.slice(0, 5) };
}
