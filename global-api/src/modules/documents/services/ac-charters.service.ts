import { BadRequestException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { EventEmitter2 } from "@nestjs/event-emitter";
import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import type { ReadStream } from "node:fs";
import { DATABASE_CONNECTION, type Database } from "@common/database/database.module";
import { FilesService } from "@common/files/files.service";
import {
  activeCharterInSeries,
  computeCharterStatus,
  nextValidUntil,
  toIsoDate,
  type CharterStatus,
} from "@common/auth/charter-access";
import { loadCharterFacts } from "@common/auth/charter-facts";
import {
  CHARTER_REJECTED,
  CHARTER_VALIDATED,
  type CharterEventPayload,
} from "@common/events/charter.events";
import { organizations } from "@modules/organizations/entities/organization.schema";
import { acMandates } from "@modules/organizations/entities/ac-mandate.schema";
import { acCharters } from "../entities/ac-charter.schema";
import { acCharterExtensions } from "../entities/ac-charter-extension.schema";
import { acCharterTemplates } from "../entities/ac-charter-template.schema";
import { acDocuments } from "../entities/ac-document.schema";
import { acDocumentVersions } from "../entities/ac-document-version.schema";
import { AcDocumentsService } from "./ac-documents.service";
import { AcDocumentCategoriesService } from "./ac-document-categories.service";
import { AcCharterTemplatesService } from "./ac-charter-templates.service";
import { CHARTER_CATEGORY_SLUG } from "../entities/ac-document-category.schema";
import type {
  AcCharterDto,
  AcCharterQueryDto,
  CharterOrgType,
  ExtendCharterDeadlineDto,
  SubmitAcCharterDto,
} from "../dto/ac-charter.dto";

type CharterRow = typeof acCharters.$inferSelect;

/** The UMBRELLA row signs nothing, so it never resolves to a charter series. */
function asCharterOrgType(type: string | null | undefined): CharterOrgType | null {
  return type === "CLUB" || type === "ASSOCIATION" ? type : null;
}

/**
 * The charter workflow: an organization uploads a signed scan, the BDE accepts
 * or refuses it, and acceptance sets the date everything else derives from.
 *
 * Clubs and associations each sign their own document. Which one is never taken
 * from the client and never guessed: every path here resolves the submitting
 * org's type and asks for THAT type's template in force. A charter whose
 * `templateId` names the other series is therefore impossible to create, and
 * `validate` refuses one that has stopped being current for its own type.
 *
 * The signed PDF is filed as an ordinary document in the org's own cabinet and
 * referenced by `documentId`. That is what "the charter lives inside the
 * Documents module" means concretely: one storage path, one download route, one
 * retention rule, and the association sees its charter where it keeps the rest
 * of its paperwork.
 */
@Injectable()
export class AcChartersService {
  constructor(
    @Inject(DATABASE_CONNECTION) private readonly db: Database,
    private readonly files: FilesService,
    private readonly documents: AcDocumentsService,
    private readonly categories: AcDocumentCategoriesService,
    private readonly templates: AcCharterTemplatesService,
    private readonly events: EventEmitter2,
  ) {}

  async list(query: AcCharterQueryDto = {}): Promise<AcCharterDto[]> {
    const filters = [isNull(acCharters.deletedAt)];
    if (query.status) filters.push(eq(acCharters.status, query.status));
    if (query.orgId) filters.push(eq(acCharters.orgId, query.orgId));
    if (query.orgType) filters.push(eq(organizations.type, query.orgType));

    // Both templates in force, so `templateOutdated` on a mixed queue is decided
    // against the row's OWN series. Compared against a single global template it
    // marks every club charter outdated the moment an association charter is
    // published, and the BDE is told to chase organizations that are up to date.
    const current = await this.templates.currentRowsByType();
    const rows = await this.db
      .select({
        charter: acCharters,
        orgName: organizations.name,
        orgType: organizations.type,
        templateVersion: acCharterTemplates.version,
        templateLabel: acCharterTemplates.label,
        mandateYear: acMandates.mandateYear,
      })
      .from(acCharters)
      .leftJoin(organizations, eq(organizations.id, acCharters.orgId))
      .leftJoin(acCharterTemplates, eq(acCharterTemplates.id, acCharters.templateId))
      .leftJoin(
        acMandates,
        and(eq(acMandates.id, acCharters.mandateId), isNull(acMandates.deletedAt)),
      )
      .where(and(...filters))
      .orderBy(desc(acCharters.uploadedAt));

    // Filenames come from a second query rather than a join. Joining
    // `ac_document_versions` would return one row PER VERSION, so a charter
    // whose document had been re-uploaded would appear twice in the BDE queue.
    const files = await this.filesByDocument(rows.map((r) => r.charter.documentId));

    return rows.map((r) => {
      const orgType = asCharterOrgType(r.orgType);
      return this.toDto(r.charter, {
        orgName: r.orgName,
        orgType,
        templateVersion: r.templateVersion,
        templateLabel: r.templateLabel,
        mandateYear: r.mandateYear,
        filename: files.get(r.charter.documentId)?.filename ?? "charte.pdf",
        mimeType: files.get(r.charter.documentId)?.mimeType ?? "application/pdf",
        currentTemplateId: (orgType ? current.get(orgType)?.id : null) ?? null,
      });
    });
  }

  /**
   * File a signed charter, validated on the spot since GENERAL-133.
   *
   * The org is stamped from the session by the caller, never taken from the
   * body, and both the type and the template are resolved server-side: an
   * organization can choose neither which version nor which SERIES it signs
   * against. A club uploading while only the association charter is published is
   * refused here rather than filed against the wrong document.
   */
  async submit(
    orgId: string,
    dto: SubmitAcCharterDto,
    file: Express.Multer.File,
    userId: string,
  ): Promise<AcCharterDto> {
    if (!file) throw new BadRequestException("La charte signée est obligatoire.");
    const orgType = await this.templates.orgTypeFor(orgId);
    const template = orgType ? await this.templates.currentRow(orgType) : null;
    if (!template) {
      throw new BadRequestException(
        "Aucune charte type n'est publiée pour le moment, il n'y a rien à signer.",
      );
    }

    const [existing] = await this.db
      .select({ id: acCharters.id })
      .from(acCharters)
      .where(
        and(
          eq(acCharters.orgId, orgId),
          eq(acCharters.status, "PENDING"),
          isNull(acCharters.deletedAt),
        ),
      )
      .limit(1);
    if (existing) {
      throw new BadRequestException(
        "Une charte est déjà en attente de validation. Retire-la d'abord si tu veux en déposer une autre.",
      );
    }

    const category = await this.categories.requireBySlug(CHARTER_CATEGORY_SLUG);
    const { documentId } = await this.documents.createCharterDocument({
      orgId,
      categoryId: category.id,
      title: `${template.label}, signée`,
      mandateId: dto.mandateId ?? null,
      file,
      uploadedBy: userId,
    });

    const [created] = await this.db
      .insert(acCharters)
      .values({
        orgId,
        templateId: template.id,
        documentId,
        status: "PENDING",
        signedPresidentName: dto.signedPresidentName,
        signedOn: dto.signedOn ?? null,
        mandateId: dto.mandateId ?? null,
        uploadedBy: userId,
      })
      .returning();

    // GENERAL-133: no BDE review for the rollout year. It starts mid-mandate with
    // every A&C's charter already signed on paper, so the upload is the record and
    // is accepted as it lands. It goes through `validate` so the current-template
    // check, `validUntil` and the supersede stay one code path, the uploader being
    // `validatedBy`. CHARTER_SUBMITTED is not emitted: its only listener files a
    // "Charte à valider" notification for the BDE, noise for a charter that is
    // already valid. To bring review back, emit CHARTER_SUBMITTED here and return
    // `this.one(created.id)`; validate/reject/withdraw and the PENDING queue are
    // untouched.
    return this.validate(created.id, userId);
  }

  /** Pull a pending submission back out of the BDE queue. */
  async withdraw(id: string, orgScope: string | undefined): Promise<{ id: string }> {
    const row = await this.require(id, orgScope);
    if (row.status !== "PENDING") {
      throw new BadRequestException("Seule une charte en attente de validation peut être retirée.");
    }
    const now = new Date();
    await this.db.transaction(async (tx) => {
      await tx
        .update(acCharters)
        .set({ deletedAt: now, updatedAt: now })
        .where(eq(acCharters.id, id));
      // The filed PDF goes with it. Keeping a system-locked document the org
      // cannot delete, attached to a submission that no longer exists, would
      // leave clutter it has no way to clear.
      await tx
        .update(acDocuments)
        .set({ deletedAt: now, updatedAt: now })
        .where(eq(acDocuments.id, row.documentId));
    });
    return { id };
  }

  /**
   * Accept a charter. This is the only thing that lifts the write block.
   *
   * Refuses a submission signed against a superseded template: validating one
   * would set a `validUntil` and then have trigger 1 immediately re-flag the
   * organization in the same second, with nobody able to explain why.
   */
  async validate(id: string, userId: string): Promise<AcCharterDto> {
    const row = await this.requirePending(id);
    // The org's OWN series. Against a single global template every club
    // submission would be refused as "not the current version" from the day the
    // association charter is published, and no club could ever be validated.
    //
    // A MISSING template is a refusal, not a pass. `submit` already requires one,
    // so the only way to reach this with none in force is an organization whose
    // TYPE changed while its charter sat in the queue, and the pending row is
    // then a signature on the other series. Treating null as "nothing to compare
    // against" would validate it and stamp a `valid_until` on a document the
    // organization was never asked to sign.
    const orgType = await this.templates.orgTypeFor(row.orgId);
    const template = orgType ? await this.templates.currentRow(orgType) : null;
    if (!template || row.templateId !== template.id) {
      throw new BadRequestException(
        "Cette charte n'est pas la version en vigueur pour ce type d'organisation. " +
          "Demande à l'organisation de déposer la version actuelle.",
      );
    }

    // Read the status BEFORE anything changes: whether this re-signature was
    // demanded by the BDE (a new template version, or a passation) decides
    // whether the association keeps the days it had already earned.
    const facts = await loadCharterFacts(this.db, row.orgId);
    const status: CharterStatus = computeCharterStatus(facts);
    const forced = status.reason === "TEMPLATE_UPDATED" || status.reason === "PASSATION";
    // Read through the same scoping `computeCharterStatus` applies, so days are
    // never carried over from a charter signed against the OTHER series. An org
    // that changed type has not signed this one, and must not start its first
    // term on the tail of a document it is no longer bound by.
    const previous = facts ? (activeCharterInSeries(facts)?.validUntil ?? null) : null;
    // Null when no validity is in force: the charter is validated with no
    // expiry, and `computeCharterStatus` reads that as "does not expire".
    const validUntil = nextValidUntil(
      previous,
      toIsoDate(new Date()),
      facts?.limits.validityDays ?? null,
      forced,
    );

    const now = new Date();
    try {
      await this.db.transaction(async (tx) => {
        // Supersede first. `ac_charters_one_active_uniq` allows exactly one live
        // charter per org, so promoting before retiring would violate it.
        await tx
          .update(acCharters)
          .set({ status: "SUPERSEDED", supersededBy: id, updatedAt: now })
          .where(
            and(
              eq(acCharters.orgId, row.orgId),
              eq(acCharters.status, "ACTIVE"),
              isNull(acCharters.deletedAt),
            ),
          );
        await tx
          .update(acCharters)
          .set({
            status: "ACTIVE",
            validatedBy: userId,
            validatedAt: now,
            validUntil,
            forcedRenewal: forced,
            rejectionReason: null,
            updatedAt: now,
          })
          .where(eq(acCharters.id, id));
      });
    } catch (err) {
      // Two BDE members validating two different submissions at the same moment.
      // The index turns that into a violation instead of two live charters with
      // different expiry dates and no defined answer for which one the guard reads.
      if ((err as { code?: string }).code === "23505") {
        throw new BadRequestException("Cette charte a déjà été traitée.");
      }
      throw err;
    }

    const updated = await this.requireRow(id);
    await this.emit(CHARTER_VALIDATED, updated, userId, { validUntil });
    return this.one(id);
  }

  async reject(id: string, reason: string, userId: string): Promise<AcCharterDto> {
    // Called for the refusal it raises on an already-decided charter.
    await this.requirePending(id);
    const now = new Date();
    await this.db
      .update(acCharters)
      .set({
        status: "REJECTED",
        rejectionReason: reason,
        validatedBy: userId,
        validatedAt: now,
        updatedAt: now,
      })
      .where(eq(acCharters.id, id));

    const updated = await this.requireRow(id);
    await this.emit(CHARTER_REJECTED, updated, userId, { rejectionReason: reason });
    // The org may upload again immediately; nothing here blocks a second attempt.
    return this.one(id);
  }

  /**
   * Push one organization's block date back, with a reason.
   *
   * The escape hatch that keeps the rule enforceable without anybody editing the
   * database by hand. Additive only: the block date is the max of the computed
   * one and any extension, so this can only ever be generous.
   */
  async extend(
    orgId: string,
    dto: ExtendCharterDeadlineDto,
    userId: string,
  ): Promise<{ orgId: string; extendedUntil: string }> {
    const today = toIsoDate(new Date());
    if (dto.extendedUntil <= today) {
      throw new BadRequestException("La date de tolérance doit être dans le futur.");
    }
    await this.db.insert(acCharterExtensions).values({
      orgId,
      extendedUntil: dto.extendedUntil,
      reason: dto.reason,
      grantedBy: userId,
    });
    return { orgId, extendedUntil: dto.extendedUntil };
  }

  async one(id: string): Promise<AcCharterDto> {
    const row = await this.requireRow(id);
    const dto = (await this.list({ orgId: row.orgId })).find((c) => c.id === id);
    if (!dto) throw new NotFoundException(`Charte ${id} introuvable`);
    return dto;
  }

  /** Current filename and type per document, for a batch of charters. */
  private async filesByDocument(
    documentIds: string[],
  ): Promise<Map<string, { filename: string; mimeType: string }>> {
    const out = new Map<string, { filename: string; mimeType: string }>();
    if (documentIds.length === 0) return out;
    const rows = await this.db
      .select({
        documentId: acDocumentVersions.documentId,
        version: acDocumentVersions.version,
        filename: acDocumentVersions.filename,
        mimeType: acDocumentVersions.mimeType,
      })
      .from(acDocumentVersions)
      .where(inArray(acDocumentVersions.documentId, documentIds));
    const best = new Map<string, number>();
    for (const row of rows) {
      if ((best.get(row.documentId) ?? -1) >= row.version) continue;
      best.set(row.documentId, row.version);
      out.set(row.documentId, { filename: row.filename, mimeType: row.mimeType });
    }
    return out;
  }

  /**
   * A charter's file, matched against its parent so a guessed id from another
   * association 404s. `restrictToOrgId` separates the A&C route from the BDE one.
   */
  async fileFor(
    id: string,
    restrictToOrgId?: string,
  ): Promise<{ filePath: string; filename: string; mimeType: string }> {
    const row = await this.require(id, restrictToOrgId);
    return this.documents.documentForDownload(row.documentId);
  }

  async openFile(file: { filePath: string }): Promise<ReadStream> {
    return this.files.openStream(file.filePath);
  }

  async listForOrg(orgId: string): Promise<AcCharterDto[]> {
    return this.list({ orgId });
  }

  private async require(id: string, orgScope: string | undefined): Promise<CharterRow> {
    const row = await this.requireRow(id);
    if (orgScope && row.orgId !== orgScope) {
      throw new NotFoundException(`Charte ${id} introuvable`);
    }
    return row;
  }

  private async requireRow(id: string): Promise<CharterRow> {
    const [row] = await this.db
      .select()
      .from(acCharters)
      .where(and(eq(acCharters.id, id), isNull(acCharters.deletedAt)))
      .limit(1);
    if (!row) throw new NotFoundException(`Charte ${id} introuvable`);
    return row;
  }

  private async requirePending(id: string): Promise<CharterRow> {
    const row = await this.requireRow(id);
    if (row.status !== "PENDING") {
      throw new BadRequestException("Cette charte a déjà été traitée.");
    }
    return row;
  }

  private async emit(
    event: string,
    row: CharterRow,
    actorUserId: string,
    extra: Partial<CharterEventPayload> = {},
  ): Promise<void> {
    const [org] = await this.db
      .select({ name: organizations.name })
      .from(organizations)
      .where(eq(organizations.id, row.orgId))
      .limit(1);
    const payload: CharterEventPayload = {
      charterId: row.id,
      orgId: row.orgId,
      orgName: org?.name ?? null,
      actorUserId,
      ...extra,
    };
    this.events.emit(event, payload);
  }

  private toDto(
    row: CharterRow,
    ctx: {
      orgName: string | null;
      orgType: CharterOrgType | null;
      templateVersion: number | null;
      templateLabel: string | null;
      mandateYear: string | null;
      filename: string;
      mimeType: string;
      currentTemplateId: string | null;
    },
  ): AcCharterDto {
    return {
      id: row.id,
      orgId: row.orgId,
      orgName: ctx.orgName,
      orgType: ctx.orgType,
      status: row.status,
      templateId: row.templateId,
      templateVersion: ctx.templateVersion,
      templateLabel: ctx.templateLabel,
      templateOutdated: !!ctx.currentTemplateId && ctx.currentTemplateId !== row.templateId,
      documentId: row.documentId,
      signedPresidentName: row.signedPresidentName,
      signedOn: row.signedOn,
      mandateId: row.mandateId,
      mandateYear: ctx.mandateYear,
      uploadedBy: row.uploadedBy,
      uploadedAt: row.uploadedAt,
      validatedBy: row.validatedBy,
      validatedAt: row.validatedAt,
      validUntil: row.validUntil,
      forcedRenewal: row.forcedRenewal,
      rejectionReason: row.rejectionReason,
      filename: ctx.filename,
      mimeType: ctx.mimeType,
    };
  }
}
