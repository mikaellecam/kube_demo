import { describe, expect, it, vi } from "vitest";
import { BadRequestException, NotFoundException } from "@nestjs/common";
import { AcCharterTemplatesService } from "./ac-charter-templates.service";
import type { Database } from "@common/database/database.module";
import type { AppSettingsService } from "@modules/settings/services/app-settings.service";
import type { FilesService } from "@common/files/files.service";
import type { AcCharterTemplate } from "../entities/ac-charter-template.schema";

/**
 * Drizzle double for `remove`: the first `limit()` answers the template lookup,
 * the second the "has anyone signed this" lookup, and `update()` is recorded so a
 * refusal can prove nothing was written.
 */
const dbFor = (template: Partial<AcCharterTemplate> | null, signed: boolean) => {
  const results: unknown[][] = [template ? [template] : [], signed ? [{ id: "charter-1" }] : []];
  const set = vi.fn();
  const updateChain = {
    set: (values: unknown) => {
      set(values);
      return updateChain;
    },
    where: () => Promise.resolve(undefined),
  };
  const chain = {
    select: () => chain,
    from: () => chain,
    where: () => chain,
    limit: () => Promise.resolve(results.shift() ?? []),
    update: () => updateChain,
  };
  return { db: chain as unknown as Database, set };
};

const template = (over: Partial<AcCharterTemplate>): Partial<AcCharterTemplate> => ({
  id: "template-1",
  orgType: "ASSOCIATION",
  version: 2,
  publishedAt: null,
  supersededAt: null,
  deletedAt: null,
  ...over,
});

const serviceFor = (row: Partial<AcCharterTemplate> | null, signed = false) => {
  const { db, set } = dbFor(row, signed);
  const service = new AcCharterTemplatesService(
    db,
    {} as unknown as FilesService,
    {
      charterLimits: () =>
        Promise.resolve({ validityDays: null, graceDays: null, onboardingDays: null }),
    } as unknown as AppSettingsService,
  );
  return { service, set };
};

describe("AcCharterTemplatesService.remove", () => {
  it("deletes a draft", async () => {
    const { service, set } = serviceFor(template({}));
    await service.remove("template-1");
    expect(set).toHaveBeenCalledWith(expect.objectContaining({ deletedAt: expect.any(Date) }));
  });

  it("deletes a superseded version nobody signed", async () => {
    const { service, set } = serviceFor(
      template({ publishedAt: new Date("2026-01-01"), supersededAt: new Date("2026-06-01") }),
    );
    await service.remove("template-1");
    expect(set).toHaveBeenCalledOnce();
  });

  /**
   * The one in force is the whole campaign: with no published template for a type,
   * `computeCharterStatus` returns NOT_APPLICABLE and every org of that type falls
   * out of the write block. Deleting it must never be a one-click action.
   */
  it("refuses the version in force and writes nothing", async () => {
    const { service, set } = serviceFor(template({ publishedAt: new Date("2026-01-01") }));
    await expect(service.remove("template-1")).rejects.toBeInstanceOf(BadRequestException);
    expect(set).not.toHaveBeenCalled();
  });

  it("refuses a version an organization signed", async () => {
    const { service, set } = serviceFor(
      template({ publishedAt: new Date("2026-01-01"), supersededAt: new Date("2026-06-01") }),
      true,
    );
    await expect(service.remove("template-1")).rejects.toBeInstanceOf(BadRequestException);
    expect(set).not.toHaveBeenCalled();
  });

  it("404s an unknown id", async () => {
    const { service } = serviceFor(null);
    await expect(service.remove("template-1")).rejects.toBeInstanceOf(NotFoundException);
  });
});
