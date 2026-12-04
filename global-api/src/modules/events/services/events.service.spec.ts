import { describe, expect, it, vi } from "vitest";
import { BadRequestException } from "@nestjs/common";
import { EventsService } from "./events.service";
import { EVENT_APPROVED } from "@common/events/events.events";
import { AuthGroup, type AuthenticatedUser } from "@common/auth/types";
import type { Database } from "@common/database/database.module";
import type { Event } from "../entities/event.schema";
import type { OrganizationsService } from "@modules/organizations/services/organizations.service";
import type { SpendingEntitiesService } from "@modules/organizations/services/spending-entities.service";
import type { EventEmitter2 } from "@nestjs/event-emitter";
import type { FilesService } from "@common/files/files.service";
import type { RegistrationsService } from "./registrations.service";
import type { EventAccessService } from "./event-access.service";
import type { EventProjectsService } from "./event-projects.service";

/**
 * Drizzle double for `archive`: `limit()` answers the ownership lookup, and the
 * two queries awaited without it (the active-registration count, then the
 * UPDATE) resolve through `then`. `update` is recorded so a refusal can prove
 * nothing was written.
 */
const dbFor = (event: Partial<Event>, activeCount: number) => {
  const update = vi.fn();
  const chain = {
    select: () => chain,
    from: () => chain,
    where: () => chain,
    set: () => chain,
    limit: () => Promise.resolve([event]),
    then: (resolve: (rows: unknown) => unknown) => resolve([{ count: activeCount }]),
    update: (...args: unknown[]) => {
      update(...args);
      return chain;
    },
  };
  return { db: chain as unknown as Database, update };
};

const serviceWith = (event: Partial<Event>, activeCount: number) => {
  const { db, update } = dbFor(event, activeCount);
  const service = new EventsService(
    db,
    {} as OrganizationsService,
    {} as SpendingEntitiesService,
    {} as EventEmitter2,
    {} as FilesService,
    {} as RegistrationsService,
    {} as EventAccessService,
    {} as EventProjectsService,
  );
  return { service, update };
};

/** A published shotgun with a live roster: both blocks apply. */
const lockedEvent: Partial<Event> = {
  id: "event-1",
  ownerOrgId: "org-1",
  publicationStatus: "PUBLISHED",
};

const user = (group: AuthGroup, orgId: string | null = null): AuthenticatedUser => ({
  sub: "user-sub",
  email: "user@insa-hdf.fr",
  name: "User",
  isRoleAccount: false,
  fullAccess: false,
  groups: [],
  group,
  orgId,
  grants: [],
});

describe("EventsService.archive — removing an event from the app", () => {
  it("refuses an owner whose event has registrations", async () => {
    const { service, update } = serviceWith(lockedEvent, 3);
    const err = await service
      .archive("event-1", user(AuthGroup.AC_ACCOUNT, "org-1"))
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BadRequestException);
    expect(update).not.toHaveBeenCalled();
  });

  it("lets BDI force it past the published results and the roster", async () => {
    const { service, update } = serviceWith(lockedEvent, 3);
    await expect(service.archive("event-1", user(AuthGroup.BDI))).resolves.toBeUndefined();
    expect(update).toHaveBeenCalledOnce();
  });

  it("lets the bureau full-access tier force it too", async () => {
    const { service, update } = serviceWith(lockedEvent, 3);
    const bureau = { ...user(AuthGroup.BDE_STAFF), fullAccess: true };
    await expect(service.archive("event-1", bureau)).resolves.toBeUndefined();
    expect(update).toHaveBeenCalledOnce();
  });
});

describe("EventsService.publish — GENERAL-110, no BDE review", () => {
  const publishing = (event: Partial<Event>) => {
    const set = vi.fn();
    const chain = {
      select: () => chain,
      from: () => chain,
      where: () => chain,
      update: () => chain,
      limit: () => Promise.resolve([event]),
      set: (patch: Partial<Event>) => {
        set(patch);
        return { where: () => ({ returning: () => Promise.resolve([{ ...event, ...patch }]) }) };
      },
    };
    const createEventEntity = vi.fn().mockResolvedValue("entity-1");
    const emit = vi.fn();
    const service = new EventsService(
      chain as unknown as Database,
      { findById: () => Promise.resolve({ name: "Club" }) } as unknown as OrganizationsService,
      { createEventEntity } as unknown as SpendingEntitiesService,
      { emit } as unknown as EventEmitter2,
      {} as FilesService,
      {} as RegistrationsService,
      {} as EventAccessService,
      {} as EventProjectsService,
    );
    return { service, set, createEventEntity, emit };
  };

  it("puts an A&C draft live through the approval path", async () => {
    const { service, set, createEventEntity, emit } = publishing({
      id: "event-1",
      ownerOrgId: "org-1",
      moderationStatus: "DRAFT",
      spendingEntityId: null,
    });
    const row = await service.publish("event-1", user(AuthGroup.AC_ACCOUNT, "org-1"));
    expect(row.moderationStatus).toBe("APPROVED");
    expect(set).toHaveBeenCalledWith(expect.objectContaining({ spendingEntityId: "entity-1" }));
    expect(createEventEntity).toHaveBeenCalledOnce();
    // The subscriber push, in-app fan-out and feed cross-post all hang off this.
    expect(emit).toHaveBeenCalledWith(EVENT_APPROVED, expect.anything());
  });

  it("lets an A&C edit its own event once it is live", async () => {
    const live: Partial<Event> = {
      id: "event-1",
      ownerOrgId: "org-1",
      moderationStatus: "APPROVED",
      registrationMode: "OPEN",
    };
    const chain = {
      select: () => chain,
      from: () => chain,
      where: () => chain,
      limit: () => Promise.resolve([live]),
      groupBy: () => Promise.resolve([]),
    };
    const tx = {
      update: () => ({
        set: (patch: Partial<Event>) => ({
          where: () => ({ returning: () => Promise.resolve([{ ...live, ...patch }]) }),
        }),
      }),
    };
    const service = new EventsService(
      chain as unknown as Database,
      { findById: () => Promise.resolve({ name: "Club" }) } as unknown as OrganizationsService,
      {} as SpendingEntitiesService,
      {} as EventEmitter2,
      {} as FilesService,
      {
        withWaitlistRefill: (_id: string, _user: unknown, fn: (t: typeof tx) => unknown) => fn(tx),
      } as unknown as RegistrationsService,
      {} as EventAccessService,
      {} as EventProjectsService,
    );
    const row = await service.update(
      "event-1",
      { title: "Nouveau titre" },
      user(AuthGroup.AC_ACCOUNT, "org-1"),
    );
    expect(row.title).toBe("Nouveau titre");
  });

  it("is a no-op on an event already live", async () => {
    const { service, set, emit } = publishing({
      id: "event-1",
      ownerOrgId: "org-1",
      moderationStatus: "APPROVED",
    });
    await service.publish("event-1", user(AuthGroup.AC_ACCOUNT, "org-1"));
    expect(set).not.toHaveBeenCalled();
    expect(emit).not.toHaveBeenCalled();
  });
});
