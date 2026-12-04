import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { and, asc, count, eq, isNull, sql } from "drizzle-orm";
import { DATABASE_CONNECTION, type Database } from "@common/database/database.module";
import { hasFullAccess, type AuthenticatedUser } from "@common/auth/types";
import {
  eventProjectVendorDeals,
  eventVendors,
  type EventVendor,
} from "../entities/event-vendor.schema";
import { CreateVendorDto, UpdateVendorDto } from "../dto/event-vendor.dto";

/** A vendor as one caller sees it: `restrictedNotes` only for the bureau. */
export type VendorView = Omit<EventVendor, "deletedAt" | "createdBy" | "restrictedNotes"> & {
  restrictedNotes?: string | null;
};

export interface VendorSummary extends VendorView {
  /** Live deals across projects, restricted ones included: a count reveals no amount. */
  dealCount: number;
}

/**
 * Owns `event_vendors` (GENERAL-171): the shared directory every BDE member
 * edits. A vendor's deals and their amounts belong to `EventVendorDealsService`,
 * which applies the restricted rule; this service never returns an amount.
 */
@Injectable()
export class EventVendorsService {
  constructor(@Inject(DATABASE_CONNECTION) private readonly db: Database) {}

  async list(user: AuthenticatedUser): Promise<VendorSummary[]> {
    const rows = await this.db
      .select({ vendor: eventVendors, dealCount: count(eventProjectVendorDeals.id) })
      .from(eventVendors)
      .leftJoin(
        eventProjectVendorDeals,
        and(
          eq(eventProjectVendorDeals.vendorId, eventVendors.id),
          isNull(eventProjectVendorDeals.deletedAt),
        ),
      )
      .where(isNull(eventVendors.deletedAt))
      .groupBy(eventVendors.id)
      .orderBy(asc(eventVendors.name));
    return rows.map(({ vendor, dealCount }) => ({ ...view(vendor, user), dealCount }));
  }

  /** Categories already used, for the form's suggestions. */
  async categories(): Promise<string[]> {
    const rows = await this.db
      .selectDistinct({ category: eventVendors.category })
      .from(eventVendors)
      .where(and(isNull(eventVendors.deletedAt), sql`${eventVendors.category} IS NOT NULL`))
      .orderBy(eventVendors.category);
    return rows.map((r) => r.category).filter((c): c is string => !!c);
  }

  async findOne(id: string, user: AuthenticatedUser): Promise<VendorView> {
    return view(await this.require(id), user);
  }

  async create(dto: CreateVendorDto, user: AuthenticatedUser): Promise<VendorView> {
    assertMayWriteRestricted(dto, user);
    const name = await this.freeName(dto.name);
    const [row] = await this.db
      .insert(eventVendors)
      .values({ name, ...details(dto), createdBy: user.sub })
      .returning();
    return view(row, user);
  }

  async update(id: string, dto: UpdateVendorDto, user: AuthenticatedUser): Promise<VendorView> {
    assertMayWriteRestricted(dto, user);
    await this.require(id);
    const patch: Partial<typeof eventVendors.$inferInsert> = {
      ...details(dto),
      updatedAt: new Date(),
    };
    if (dto.name !== undefined) patch.name = await this.freeName(dto.name, id);
    const [row] = await this.db
      .update(eventVendors)
      .set(patch)
      .where(eq(eventVendors.id, id))
      .returning();
    return view(row, user);
  }

  /** Soft: the deals that name it keep it, with its contacts. */
  async remove(id: string): Promise<void> {
    await this.require(id);
    await this.db
      .update(eventVendors)
      .set({ deletedAt: new Date(), updatedAt: new Date() })
      .where(eq(eventVendors.id, id));
  }

  /** For a new deal: only a live vendor can be engaged. */
  async require(id: string): Promise<EventVendor> {
    const [row] = await this.db
      .select()
      .from(eventVendors)
      .where(and(eq(eventVendors.id, id), isNull(eventVendors.deletedAt)))
      .limit(1);
    if (!row) throw new NotFoundException("Prestataire introuvable.");
    return row;
  }

  private async freeName(name: string, exceptId?: string): Promise<string> {
    const clean = name.trim();
    if (!clean) throw new BadRequestException("Le nom du prestataire est vide.");
    const [clash] = await this.db
      .select({ id: eventVendors.id })
      .from(eventVendors)
      .where(
        and(sql`lower(${eventVendors.name}) = lower(${clean})`, isNull(eventVendors.deletedAt)),
      )
      .limit(1);
    if (clash && clash.id !== exceptId) throw new ConflictException("Ce prestataire existe déjà.");
    return clean;
  }
}

/** The optional fields a dto sets: trimmed, blanks stored as null, absent ones left out. */
function details(dto: UpdateVendorDto): Partial<typeof eventVendors.$inferInsert> {
  const out: Partial<typeof eventVendors.$inferInsert> = {};
  for (const key of [
    "category",
    "contactName",
    "email",
    "phone",
    "website",
    "notes",
    "restrictedNotes",
  ] as const) {
    if (dto[key] !== undefined) out[key] = dto[key]?.trim() || null;
  }
  return out;
}

/** The bureau only (BDI included): a project's responsables get no more than any member. */
function assertMayWriteRestricted(dto: UpdateVendorDto, user: AuthenticatedUser): void {
  if (dto.restrictedNotes !== undefined && !hasFullAccess(user)) {
    throw new ForbiddenException("Seul le bureau peut écrire les notes restreintes.");
  }
}

function view(row: EventVendor, user: AuthenticatedUser): VendorView {
  const { deletedAt: _d, createdBy: _c, restrictedNotes, ...rest } = row;
  return hasFullAccess(user) ? { ...rest, restrictedNotes } : rest;
}
