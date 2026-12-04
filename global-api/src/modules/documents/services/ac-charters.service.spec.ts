import { describe, expect, it, vi } from "vitest";
import { BadRequestException } from "@nestjs/common";
import type { EventEmitter2 } from "@nestjs/event-emitter";
import { CHARTER_SUBMITTED } from "@common/events/charter.events";
import { AcChartersService } from "./ac-charters.service";
import type { Database } from "@common/database/database.module";
import type { FilesService } from "@common/files/files.service";
import type { AcDocumentsService } from "./ac-documents.service";
import type { AcDocumentCategoriesService } from "./ac-document-categories.service";
import type { AcCharterTemplatesService } from "./ac-charter-templates.service";
import type { AcCharterDto } from "../dto/ac-charter.dto";

/**
 * Drizzle double for `submit`: `limit()` answers the "already pending" lookup and
 * `insert().values().returning()` hands back the new row, whose values are kept.
 */
const serviceFor = (pending: { id: string } | null) => {
  const inserted = vi.fn();
  const chain = {
    select: () => chain,
    from: () => chain,
    where: () => chain,
    limit: () => Promise.resolve(pending ? [pending] : []),
    insert: () => ({
      values: (values: Record<string, unknown>) => {
        inserted(values);
        return { returning: () => Promise.resolve([{ id: "charter-1", ...values }]) };
      },
    }),
  };
  const createCharterDocument = vi.fn().mockResolvedValue({ documentId: "doc-1" });
  const emit = vi.fn();
  const service = new AcChartersService(
    chain as unknown as Database,
    {} as unknown as FilesService,
    { createCharterDocument } as unknown as AcDocumentsService,
    {
      requireBySlug: () => Promise.resolve({ id: "category-1" }),
    } as unknown as AcDocumentCategoriesService,
    {
      orgTypeFor: () => Promise.resolve("ASSOCIATION"),
      currentRow: () => Promise.resolve({ id: "template-1", label: "Charte des associations" }),
    } as unknown as AcCharterTemplatesService,
    { emit } as unknown as EventEmitter2,
  );
  const validated = { id: "charter-1", status: "ACTIVE" } as AcCharterDto;
  const validate = vi.spyOn(service, "validate").mockResolvedValue(validated);
  return { service, inserted, createCharterDocument, emit, validate, validated };
};

const upload = (service: AcChartersService) =>
  service.submit(
    "org-1",
    { signedPresidentName: "Camille Martin" },
    { originalname: "charte.pdf" } as Express.Multer.File,
    "user-1",
  );

describe("AcChartersService.submit (GENERAL-133)", () => {
  /**
   * The rollout year: the upload is the record. It is still inserted PENDING so
   * that `validate`, which only accepts a pending row, is the one path that sets
   * `validUntil` and supersedes, with the uploader as the validator.
   */
  it("validates the upload on the spot, as the uploader, and returns the validated row", async () => {
    const { service, inserted, validate, validated } = serviceFor(null);
    await expect(upload(service)).resolves.toBe(validated);
    expect(inserted).toHaveBeenCalledWith(
      expect.objectContaining({
        status: "PENDING",
        templateId: "template-1",
        uploadedBy: "user-1",
      }),
    );
    expect(validate).toHaveBeenCalledWith("charter-1", "user-1");
  });

  /** "Charte à valider" for a charter that is already valid is noise in the BDE bell. */
  it("does not file the charter in the BDE review queue", async () => {
    const { service, emit } = serviceFor(null);
    await upload(service);
    expect(emit).not.toHaveBeenCalledWith(CHARTER_SUBMITTED, expect.anything());
  });

  /** A row left PENDING from before GENERAL-133 must be withdrawn or decided first. */
  it("still refuses while a legacy pending charter sits in the queue", async () => {
    const { service, createCharterDocument, validate } = serviceFor({ id: "legacy" });
    await expect(upload(service)).rejects.toBeInstanceOf(BadRequestException);
    expect(createCharterDocument).not.toHaveBeenCalled();
    expect(validate).not.toHaveBeenCalled();
  });
});
