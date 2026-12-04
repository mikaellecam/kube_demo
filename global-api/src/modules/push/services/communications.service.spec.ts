import { describe, expect, it, vi } from "vitest";
import type { Database } from "@common/database/database.module";
import { AuthGroup, type AuthenticatedUser } from "@common/auth/types";
import type { NotificationsService } from "@modules/notifications/services/notifications.service";
import type { NotificationPreferencesService } from "@modules/subscriptions/services/notification-preferences.service";
import type { OrganizationsService } from "@modules/organizations/services/organizations.service";
import type { AudienceService } from "./audience.service";
import type { PushSenderService } from "./push-sender.service";
import { CommunicationsService, withSender } from "./communications.service";

/** Every builder call returns the chain; awaiting it yields the inserted campaign. */
function chainDb(): Database {
  const chain: Record<string | symbol, unknown> = new Proxy(
    {},
    {
      get(_target, prop) {
        if (prop === "then")
          return (resolve: (v: unknown) => unknown) => resolve([{ id: "camp-1" }]);
        return () => chain;
      },
    },
  );
  return chain as unknown as Database;
}

function build() {
  const audience = {
    assertEventLinkAllowed: vi.fn().mockResolvedValue(undefined),
    resolve: vi.fn().mockResolvedValue(["stu-1"]),
  } as unknown as AudienceService;
  const pushSender = { sendToStudents: vi.fn().mockResolvedValue({ sent: 1, failed: 0 }) };
  const notifications = { createMany: vi.fn().mockResolvedValue(undefined) };
  const preferences = {
    filterPushable: vi.fn().mockImplementation((ids: string[]) => Promise.resolve(ids)),
  } as unknown as NotificationPreferencesService;
  const organizations = { findById: vi.fn().mockResolvedValue({ name: "Club Rock" }) };
  const service = new CommunicationsService(
    chainDb(),
    audience,
    pushSender as unknown as PushSenderService,
    notifications as unknown as NotificationsService,
    preferences,
    organizations as unknown as OrganizationsService,
  );
  return { service, pushSender, notifications, organizations };
}

const user = (group: AuthGroup, orgId: string | null) =>
  ({ sub: "u-1", group, orgId, grants: [] }) as unknown as AuthenticatedUser;

const input = {
  title: "Concert vendredi",
  body: "Venez nombreux",
  category: "announcement",
  audience: { kind: "subscribers" as const, orgId: "body-org" },
};

describe("withSender (GENERAL-130)", () => {
  it("prefixes the sender", () => {
    expect(withSender("Club Rock", "Concert vendredi")).toBe("Club Rock · Concert vendredi");
  });

  it("does not double a title that already names the sender", () => {
    expect(withSender("Club Rock", "club rock : concert")).toBe("club rock : concert");
    expect(withSender("BDE", "BDE")).toBe("BDE");
  });

  it("still prefixes when the name is only the start of a longer word", () => {
    expect(withSender("Gala", "Galette des rois")).toBe("Gala · Galette des rois");
  });
});

describe("CommunicationsService.broadcast sender (GENERAL-130)", () => {
  it("names the A&C from the session's org, not the request body", async () => {
    const { service, pushSender, notifications, organizations } = build();
    await service.broadcast(input, user(AuthGroup.AC_ACCOUNT, "session-org"));

    expect(organizations.findById).toHaveBeenCalledWith("session-org");
    expect(pushSender.sendToStudents).toHaveBeenCalledWith(
      ["stu-1"],
      expect.objectContaining({ title: "Club Rock · Concert vendredi" }),
    );
    expect(notifications.createMany).toHaveBeenCalledWith([
      expect.objectContaining({ title: "Club Rock · Concert vendredi" }),
    ]);
  });

  it("names the BDE for a staff send", async () => {
    const { service, pushSender, organizations } = build();
    await service.broadcast(input, user(AuthGroup.BDI, null));

    expect(organizations.findById).not.toHaveBeenCalled();
    expect(pushSender.sendToStudents).toHaveBeenCalledWith(
      ["stu-1"],
      expect.objectContaining({ title: "BDE · Concert vendredi" }),
    );
  });
});
