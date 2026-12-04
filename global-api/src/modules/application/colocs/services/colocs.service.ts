import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from "@nestjs/common";
import { and, asc, desc, eq, inArray, isNull, type SQL } from "drizzle-orm";
import { DATABASE_CONNECTION, type Database } from "@common/database/database.module";
import { FilesService } from "@common/files/files.service";
import { isInsideMapBounds } from "@common/geo/map-bounds";
import { students } from "@modules/students/entities/student.schema";
import { colocRevisions, colocs, type Coloc, type ColocRevision } from "../entities/coloc.schema";
import { colocOffers } from "../entities/coloc-offer.schema";
import { colocTransfers } from "../entities/coloc-transfer.schema";
import type {
  ColocAdminDto,
  ColocContentDto,
  ColocOfferDto,
  ColocPublicDto,
  ColocReviewDto,
  ColocRevisionDto,
  ColocRevisionStatus,
  ColocStudentDto,
  GeocodeResultDto,
  MyColocDto,
  UpdateColocAdminDto,
} from "../dto/coloc.dto";
import { findDuplicateCandidates, type DuplicateSubject } from "./coloc-duplicates";
import { ColocOffersService } from "./coloc-offers.service";
import { ColocTransfersService } from "./coloc-transfers.service";

/** IGN Géoplateforme, the national address base (successor of api-adresse.data.gouv.fr). */
const GEOCODER_URL = "https://data.geopf.fr/geocodage/search";
/** Biases suggestions towards the campus, so "rue de Famars" means Valenciennes. */
const GEOCODER_BIAS = { lat: 50.32328, lon: 3.51302 };

const studentColumns = {
  id: students.id,
  firstName: students.firstName,
  lastName: students.lastName,
  promotion: students.promotion,
  schoolEmail: students.schoolEmail,
  personalEmail: students.personalEmail,
  bdeEmail: students.bdeEmail,
};

function isUniqueViolation(err: unknown): boolean {
  return (err as { code?: string }).code === "23505";
}

/** The content fields, normalised the way they are stored. */
function contentOf(c: ColocContentDto) {
  return {
    name: c.name.trim(),
    description: c.description?.trim() || null,
    logoUrl: c.logoUrl ?? null,
    instagram: c.instagram ?? null,
    addressLabel: c.addressLabel.trim(),
    lat: c.lat,
    lng: c.lng,
  };
}

function toRevisionDto(r: ColocRevision): ColocRevisionDto {
  return {
    id: r.id,
    colocId: r.colocId,
    status: r.status,
    name: r.name,
    description: r.description,
    logoUrl: r.logoUrl,
    instagram: r.instagram,
    addressLabel: r.addressLabel,
    lat: r.lat,
    lng: r.lng,
    createdAt: r.createdAt.toISOString(),
    reviewedAt: r.reviewedAt?.toISOString() ?? null,
    rejectionReason: r.rejectionReason,
  };
}

function toPublicDto(c: Coloc, offer: ColocOfferDto | null = null): ColocPublicDto {
  return {
    id: c.id,
    name: c.name,
    description: c.description,
    logoUrl: c.logoUrl,
    instagram: c.instagram,
    // The owner's toggle governs the address as well as the pin.
    addressLabel: c.showOnMap ? c.addressLabel : null,
    lat: c.showOnMap ? c.lat : null,
    lng: c.showOnMap ? c.lng : null,
    offer,
  };
}

/** Colocs looking for people first, soonest date first; the rest by name. */
function byOfferThenName(a: ColocPublicDto, b: ColocPublicDto): number {
  if (a.offer && b.offer) return a.offer.availableFrom.localeCompare(b.offer.availableFrom);
  if (a.offer) return -1;
  if (b.offer) return 1;
  return a.name.localeCompare(b.name, "fr");
}

function toAdminDto(
  c: Coloc,
  owner: ColocStudentDto,
  pendingRevisionId: string | null,
  offer: ColocOfferDto | null,
): ColocAdminDto {
  return {
    id: c.id,
    name: c.name,
    description: c.description,
    logoUrl: c.logoUrl,
    instagram: c.instagram,
    addressLabel: c.addressLabel,
    lat: c.lat,
    lng: c.lng,
    showOnMap: c.showOnMap,
    isHidden: c.isHidden,
    owner,
    pendingRevisionId,
    offer,
    createdAt: c.createdAt.toISOString(),
    updatedAt: c.updatedAt.toISOString(),
  };
}

/**
 * Student-declared colocations (GENERAL-140). A student sends a request, the
 * BDE validates it, and only then does anything reach other students: the
 * request lives in `coloc_revisions`, approval copies it onto `colocs`.
 */
@Injectable()
export class ColocsService {
  private readonly logger = new Logger(ColocsService.name);

  constructor(
    @Inject(DATABASE_CONNECTION) private readonly db: Database,
    private readonly files: FilesService,
    private readonly offers: ColocOffersService,
    private readonly transfers: ColocTransfersService,
  ) {}

  /** The live coloc this student owns, for the owner-only routes. */
  async requireOwnedColocId(studentId: string): Promise<string> {
    const owned = await this.ownedColoc(studentId);
    if (!owned) throw new NotFoundException("Tu ne gères aucune coloc.");
    return owned.id;
  }

  /** A live coloc, hidden or not, for the BDE routes. */
  async requireLiveColoc(id: string): Promise<void> {
    const [row] = await this.db
      .select({ id: colocs.id })
      .from(colocs)
      .where(and(eq(colocs.id, id), isNull(colocs.deletedAt)))
      .limit(1);
    if (!row) throw new NotFoundException("Coloc introuvable.");
  }

  // ── the owner (mobile) ─────────────────────────────────────────────────────

  private async ownedColoc(studentId: string): Promise<Coloc | null> {
    const [row] = await this.db
      .select()
      .from(colocs)
      .where(and(eq(colocs.ownerStudentId, studentId), isNull(colocs.deletedAt)))
      .limit(1);
    return row ?? null;
  }

  private async pendingOf(studentId: string): Promise<ColocRevision | null> {
    const [row] = await this.db
      .select()
      .from(colocRevisions)
      .where(
        and(
          eq(colocRevisions.studentId, studentId),
          eq(colocRevisions.status, "PENDING"),
          isNull(colocRevisions.deletedAt),
        ),
      )
      .limit(1);
    return row ?? null;
  }

  async mine(studentId: string): Promise<MyColocDto> {
    const [coloc, pending, [rejected]] = await Promise.all([
      this.ownedColoc(studentId),
      this.pendingOf(studentId),
      this.db
        .select()
        .from(colocRevisions)
        .where(
          and(
            eq(colocRevisions.studentId, studentId),
            eq(colocRevisions.status, "REJECTED"),
            isNull(colocRevisions.deletedAt),
          ),
        )
        .orderBy(desc(colocRevisions.reviewedAt))
        .limit(1),
    ]);
    // A refusal stands until the student sends again or something gets approved.
    const [approved] = await this.db
      .select({ reviewedAt: colocRevisions.reviewedAt })
      .from(colocRevisions)
      .where(and(eq(colocRevisions.studentId, studentId), eq(colocRevisions.status, "APPROVED")))
      .orderBy(desc(colocRevisions.reviewedAt))
      .limit(1);
    const rejectionStands =
      rejected &&
      !pending &&
      (rejected.reviewedAt?.getTime() ?? 0) > (approved?.reviewedAt?.getTime() ?? 0);
    const [offers, outgoingTransfer, incomingTransfers] = await Promise.all([
      this.offers.openOffersFor(coloc ? [coloc.id] : []),
      this.transfers.outgoingFor(studentId),
      this.transfers.incomingFor(studentId),
    ]);

    return {
      coloc: coloc
        ? {
            ...toPublicDto(coloc, offers.get(coloc.id) ?? null),
            addressLabel: coloc.addressLabel,
            lat: coloc.lat,
            lng: coloc.lng,
            showOnMap: coloc.showOnMap,
            isHidden: coloc.isHidden,
          }
        : null,
      pending: pending ? toRevisionDto(pending) : null,
      lastRejection: rejectionStands
        ? {
            reason: rejected.rejectionReason,
            reviewedAt: rejected.reviewedAt?.toISOString() ?? null,
            request: toRevisionDto(rejected),
          }
        : null,
      outgoingTransfer,
      incomingTransfers,
    };
  }

  /**
   * Send a creation or an edit for validation. A request already in flight is
   * replaced, so the student never has two in the queue.
   */
  async submit(studentId: string, content: ColocContentDto): Promise<ColocRevisionDto> {
    const fields = contentOf(content);
    const [owned, pending] = await Promise.all([
      this.ownedColoc(studentId),
      this.pendingOf(studentId),
    ]);
    if (pending) {
      const [row] = await this.db
        .update(colocRevisions)
        .set({ ...fields, colocId: owned?.id ?? null, updatedAt: new Date() })
        .where(eq(colocRevisions.id, pending.id))
        .returning();
      return toRevisionDto(row);
    }
    try {
      const [row] = await this.db
        .insert(colocRevisions)
        .values({ ...fields, colocId: owned?.id ?? null, studentId })
        .returning();
      return toRevisionDto(row);
    } catch (err) {
      // Two sends racing: the partial unique kept one, which is the outcome wanted.
      if (isUniqueViolation(err)) {
        throw new BadRequestException("Une demande est déjà en cours de validation.");
      }
      throw err;
    }
  }

  async withdraw(studentId: string): Promise<{ id: string }> {
    const pending = await this.pendingOf(studentId);
    if (!pending) throw new BadRequestException("Aucune demande en cours de validation.");
    await this.db
      .update(colocRevisions)
      .set({ deletedAt: new Date(), updatedAt: new Date() })
      .where(eq(colocRevisions.id, pending.id));
    return { id: pending.id };
  }

  async setVisibility(studentId: string, showOnMap: boolean): Promise<MyColocDto> {
    const owned = await this.ownedColoc(studentId);
    if (!owned) throw new NotFoundException("Tu ne gères aucune coloc.");
    await this.db
      .update(colocs)
      .set({ showOnMap, updatedAt: new Date() })
      .where(eq(colocs.id, owned.id));
    return this.mine(studentId);
  }

  /** The owner closes their coloc: it disappears, along with any request in flight. */
  async deleteMine(studentId: string): Promise<{ id: string }> {
    const owned = await this.ownedColoc(studentId);
    if (!owned) throw new NotFoundException("Tu ne gères aucune coloc.");
    await this.softDelete(owned.id);
    return { id: owned.id };
  }

  async uploadLogo(file: Express.Multer.File): Promise<{ url: string }> {
    if (!file) throw new BadRequestException("Aucun fichier reçu.");
    const allowed = ["image/png", "image/jpeg", "image/webp"];
    if (!allowed.includes(file.mimetype)) {
      throw new BadRequestException("Format non supporté (PNG, JPEG ou WEBP).");
    }
    const stored = await this.files.saveFile("coloc-logos", file, "image");
    return { url: `/api/application/coloc-logos/${stored.filename}` };
  }

  // ── every student (mobile) ─────────────────────────────────────────────────

  async listPublic(): Promise<ColocPublicDto[]> {
    const rows = await this.db
      .select()
      .from(colocs)
      .where(and(eq(colocs.isHidden, false), isNull(colocs.deletedAt)));
    const offers = await this.offers.openOffersFor(rows.map((r) => r.id));
    return rows.map((r) => toPublicDto(r, offers.get(r.id) ?? null)).sort(byOfferThenName);
  }

  async findPublic(id: string): Promise<ColocPublicDto> {
    const [row] = await this.db
      .select()
      .from(colocs)
      .where(and(eq(colocs.id, id), eq(colocs.isHidden, false), isNull(colocs.deletedAt)))
      .limit(1);
    if (!row) throw new NotFoundException("Cette coloc n'existe pas ou plus.");
    const offers = await this.offers.openOffersFor([row.id]);
    return toPublicDto(row, offers.get(row.id) ?? null);
  }

  /**
   * Address suggestions inside the map area, through the national address
   * base. Proxied rather than called from the apps so both clients share one
   * filter and students' IPs stay with us.
   */
  async geocode(q: string): Promise<GeocodeResultDto[]> {
    const url = new URL(GEOCODER_URL);
    url.searchParams.set("q", q);
    url.searchParams.set("index", "address");
    url.searchParams.set("autocomplete", "1");
    url.searchParams.set("limit", "10");
    url.searchParams.set("lat", String(GEOCODER_BIAS.lat));
    url.searchParams.set("lon", String(GEOCODER_BIAS.lon));
    let body: unknown;
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      body = await res.json();
    } catch (err) {
      this.logger.warn(`Geocoder unavailable: ${(err as Error).message}`);
      throw new ServiceUnavailableException(
        "La recherche d'adresse ne répond pas. Réessaie dans un instant.",
      );
    }
    const features = (body as { features?: unknown }).features;
    if (!Array.isArray(features)) return [];
    const out: GeocodeResultDto[] = [];
    for (const f of features as {
      geometry?: { coordinates?: unknown };
      properties?: { label?: unknown };
    }[]) {
      const coords = f.geometry?.coordinates;
      const label = f.properties?.label;
      if (!Array.isArray(coords) || typeof label !== "string") continue;
      const [lng, lat] = coords as unknown[];
      if (typeof lat !== "number" || typeof lng !== "number") continue;
      if (!isInsideMapBounds(lat, lng)) continue;
      out.push({ label, lat, lng });
    }
    return out.slice(0, 5);
  }

  // ── the BDE (dashboard) ────────────────────────────────────────────────────

  async listRevisions(status: ColocRevisionStatus | undefined): Promise<ColocReviewDto[]> {
    const where: SQL[] = [isNull(colocRevisions.deletedAt)];
    if (status) where.push(eq(colocRevisions.status, status));
    const rows = await this.db
      .select({ revision: colocRevisions, student: studentColumns })
      .from(colocRevisions)
      .innerJoin(students, eq(students.id, colocRevisions.studentId))
      .where(and(...where))
      .orderBy(desc(colocRevisions.createdAt))
      .limit(200);

    const anyPending = rows.some((r) => r.revision.status === "PENDING");
    const live = anyPending || rows.some((r) => r.revision.colocId) ? await this.listAdmin() : [];
    const liveById = new Map(live.map((c) => [c.id, c]));
    // Duplicates are only worth computing for what is still to decide.
    const pool: DuplicateSubject[] = anyPending
      ? [
          ...live.map((c) => ({ ...c, kind: "COLOC" as const })),
          ...rows
            .filter((r) => r.revision.status === "PENDING")
            .map((r) => ({ ...r.revision, kind: "REQUEST" as const })),
        ]
      : [];

    return rows.map(({ revision, student }) => ({
      ...toRevisionDto(revision),
      student,
      live: revision.colocId ? (liveById.get(revision.colocId) ?? null) : null,
      duplicates:
        revision.status === "PENDING"
          ? findDuplicateCandidates(
              revision,
              pool.filter((s) => s.id !== revision.id && s.id !== revision.colocId),
            )
          : [],
    }));
  }

  /** Approve, optionally with the reviewer's corrections: the content goes live. */
  async approve(id: string, reviewerId: string, corrected?: ColocContentDto) {
    return this.db.transaction(async (tx) => {
      const [revision] = await tx
        .select()
        .from(colocRevisions)
        .where(and(eq(colocRevisions.id, id), isNull(colocRevisions.deletedAt)))
        .for("update")
        .limit(1);
      if (!revision) throw new NotFoundException("Demande introuvable.");
      if (revision.status !== "PENDING") {
        throw new BadRequestException("Cette demande a déjà été traitée.");
      }
      const fields = corrected ? contentOf(corrected) : contentOf(revision);
      const now = new Date();

      let colocId = revision.colocId;
      if (colocId) {
        const [updated] = await tx
          .update(colocs)
          .set({ ...fields, updatedAt: now })
          .where(and(eq(colocs.id, colocId), isNull(colocs.deletedAt)))
          .returning({ id: colocs.id });
        if (!updated) throw new BadRequestException("Cette coloc a été supprimée entre-temps.");
      } else {
        try {
          const [created] = await tx
            .insert(colocs)
            .values({ ...fields, ownerStudentId: revision.studentId })
            .returning({ id: colocs.id });
          colocId = created.id;
        } catch (err) {
          if (isUniqueViolation(err)) {
            throw new BadRequestException("Cet étudiant gère déjà une coloc.");
          }
          throw err;
        }
      }

      // The approved row records what actually went live, corrections included.
      const [row] = await tx
        .update(colocRevisions)
        .set({
          ...fields,
          colocId,
          status: "APPROVED",
          reviewedBy: reviewerId,
          reviewedAt: now,
          rejectionReason: null,
          updatedAt: now,
        })
        .where(eq(colocRevisions.id, id))
        .returning();
      return toRevisionDto(row);
    });
  }

  async reject(id: string, reviewerId: string, reason: string): Promise<ColocRevisionDto> {
    const now = new Date();
    const [row] = await this.db
      .update(colocRevisions)
      .set({
        status: "REJECTED",
        reviewedBy: reviewerId,
        reviewedAt: now,
        rejectionReason: reason.trim(),
        updatedAt: now,
      })
      .where(
        and(
          eq(colocRevisions.id, id),
          eq(colocRevisions.status, "PENDING"),
          isNull(colocRevisions.deletedAt),
        ),
      )
      .returning();
    if (!row) throw new BadRequestException("Cette demande n'est plus en attente.");
    return toRevisionDto(row);
  }

  /** Every live coloc, hidden ones included, with its owner. */
  async listAdmin(): Promise<ColocAdminDto[]> {
    const rows = await this.db
      .select({ coloc: colocs, owner: studentColumns })
      .from(colocs)
      .innerJoin(students, eq(students.id, colocs.ownerStudentId))
      .where(isNull(colocs.deletedAt))
      .orderBy(asc(colocs.name));
    const ids = rows.map((r) => r.coloc.id);
    const pending =
      ids.length === 0
        ? []
        : await this.db
            .select({ id: colocRevisions.id, colocId: colocRevisions.colocId })
            .from(colocRevisions)
            .where(
              and(
                inArray(colocRevisions.colocId, ids),
                eq(colocRevisions.status, "PENDING"),
                isNull(colocRevisions.deletedAt),
              ),
            );
    const pendingByColoc = new Map(pending.map((p) => [p.colocId, p.id]));
    const offers = await this.offers.openOffersFor(ids);
    return rows.map((r) =>
      toAdminDto(
        r.coloc,
        r.owner,
        pendingByColoc.get(r.coloc.id) ?? null,
        offers.get(r.coloc.id) ?? null,
      ),
    );
  }

  /** BDE edit, immediate: the BDE is the content authority. */
  async updateAdmin(id: string, dto: UpdateColocAdminDto): Promise<ColocAdminDto> {
    const patch: Partial<typeof colocs.$inferInsert> = { updatedAt: new Date() };
    if (dto.name !== undefined) patch.name = dto.name.trim();
    if (dto.description !== undefined) patch.description = dto.description?.trim() || null;
    if (dto.logoUrl !== undefined) patch.logoUrl = dto.logoUrl ?? null;
    if (dto.instagram !== undefined) patch.instagram = dto.instagram ?? null;
    if (dto.isHidden !== undefined) patch.isHidden = dto.isHidden;
    // An address moves as a whole: label and point come from the same geocode.
    if (dto.addressLabel !== undefined || dto.lat !== undefined || dto.lng !== undefined) {
      if (dto.addressLabel === undefined || dto.lat === undefined || dto.lng === undefined) {
        throw new BadRequestException("Une adresse se modifie en entier (libellé et position).");
      }
      patch.addressLabel = dto.addressLabel.trim();
      patch.lat = dto.lat;
      patch.lng = dto.lng;
    }
    const [row] = await this.db
      .update(colocs)
      .set(patch)
      .where(and(eq(colocs.id, id), isNull(colocs.deletedAt)))
      .returning({ id: colocs.id });
    if (!row) throw new NotFoundException("Coloc introuvable.");
    const updated = (await this.listAdmin()).find((c) => c.id === id);
    if (!updated) throw new NotFoundException("Coloc introuvable.");
    return updated;
  }

  async removeAdmin(id: string): Promise<{ id: string }> {
    const [row] = await this.db
      .select({ id: colocs.id })
      .from(colocs)
      .where(and(eq(colocs.id, id), isNull(colocs.deletedAt)))
      .limit(1);
    if (!row) throw new NotFoundException("Coloc introuvable.");
    await this.softDelete(id);
    return { id };
  }

  private async softDelete(colocId: string): Promise<void> {
    const now = new Date();
    await this.db.transaction(async (tx) => {
      await tx.update(colocs).set({ deletedAt: now, updatedAt: now }).where(eq(colocs.id, colocId));
      // An edit waiting for a coloc that no longer exists has nothing to approve.
      await tx
        .update(colocRevisions)
        .set({ deletedAt: now, updatedAt: now })
        .where(
          and(
            eq(colocRevisions.colocId, colocId),
            eq(colocRevisions.status, "PENDING"),
            isNull(colocRevisions.deletedAt),
          ),
        );
      // Nobody can join or take over a coloc that is gone.
      await tx
        .update(colocOffers)
        .set({ closedAt: now, updatedAt: now })
        .where(
          and(
            eq(colocOffers.colocId, colocId),
            isNull(colocOffers.closedAt),
            isNull(colocOffers.deletedAt),
          ),
        );
      await tx
        .update(colocTransfers)
        .set({ status: "CANCELLED", decidedAt: now, updatedAt: now })
        .where(and(eq(colocTransfers.colocId, colocId), eq(colocTransfers.status, "PENDING")));
    });
  }
}
