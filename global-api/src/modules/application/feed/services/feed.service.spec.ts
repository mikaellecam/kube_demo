import { describe, expect, it, vi } from "vitest";
import { FeedService } from "./feed.service";
import { FEED_POST_PUBLISHED } from "@common/events/feed.events";
import { AuthGroup, type AuthenticatedUser } from "@common/auth/types";
import type { Database } from "@common/database/database.module";
import type { FeedPost } from "../entities/feed-post.schema";
import type { OrganizationsService } from "@modules/organizations/services/organizations.service";
import type { AppSubmissionsService } from "@modules/application/content/services/app-submissions.service";
import type { EventEmitter2 } from "@nestjs/event-emitter";
import type { FilesService } from "@common/files/files.service";

const acUser: AuthenticatedUser = {
  sub: "user-sub",
  email: "user@insa-hdf.fr",
  name: "User",
  isRoleAccount: false,
  fullAccess: false,
  groups: [],
  group: AuthGroup.AC_ACCOUNT,
  orgId: "org-1",
  grants: [],
};

describe("FeedService.publish — GENERAL-110, no BDE review", () => {
  const publishing = (post: Partial<FeedPost>) => {
    const set = vi.fn();
    const chain = {
      select: () => chain,
      from: () => chain,
      where: () => chain,
      update: () => chain,
      limit: () => Promise.resolve([post]),
      set: (patch: Partial<FeedPost>) => {
        set(patch);
        return { where: () => ({ returning: () => Promise.resolve([{ ...post, ...patch }]) }) };
      },
    };
    const emit = vi.fn();
    const service = new FeedService(
      chain as unknown as Database,
      { findById: () => Promise.resolve({ name: "Club" }) } as unknown as OrganizationsService,
      {} as AppSubmissionsService,
      { emit } as unknown as EventEmitter2,
      {} as FilesService,
    );
    return { service, set, emit };
  };

  it("puts an A&C draft live and notifies its followers", async () => {
    const { service, emit } = publishing({
      id: "post-1",
      authorOrgId: "org-1",
      moderationStatus: "DRAFT",
      pushedAt: null,
    });
    const row = await service.publish("post-1", acUser);
    expect(row.moderationStatus).toBe("APPROVED");
    expect(row.publishedAt).toBeInstanceOf(Date);
    expect(emit).toHaveBeenCalledWith(FEED_POST_PUBLISHED, expect.anything());
  });

  it("is a no-op on a post already live", async () => {
    const { service, set, emit } = publishing({
      id: "post-1",
      authorOrgId: "org-1",
      moderationStatus: "APPROVED",
    });
    await service.publish("post-1", acUser);
    expect(set).not.toHaveBeenCalled();
    expect(emit).not.toHaveBeenCalled();
  });
});
