import { Inject, Injectable } from "@nestjs/common";
import { and, eq, isNull } from "drizzle-orm";
import { DATABASE_CONNECTION, type Database } from "@common/database/database.module";
import type { AuthenticatedUser } from "@common/auth/types";
import {
  organizations,
  type Organization,
  type OrganizationLegalInfo,
} from "../entities/organization.schema";
import { BdeInfoResponse, UpsertBdeInfoDto } from "../dto/bde-info.dto";
import { OrganizationType } from "../dto/organization.dto";
import { OrganizationsService } from "./organizations.service";

const DEFAULT_BDE_NAME = "BDE INSA HdF";

/**
 * The BDE's own identity. The BDE is modeled as the single `UMBRELLA`
 * organization row (a load-bearing singleton: default NDF charge target, parent
 * of every pôle's spending entity, and source of the legal header on every
 * generated PDF). This service is the canonical place to read/edit it and to
 * bootstrap it on first use.
 */
@Injectable()
export class BdeInfoService {
  constructor(
    @Inject(DATABASE_CONNECTION) private readonly db: Database,
    private readonly organizations: OrganizationsService,
  ) {}

  /** The BDE info, or `null` when the BDE org hasn't been set up yet. */
  async get(): Promise<BdeInfoResponse | null> {
    const row = await this.findUmbrellaOrNull();
    return row ? this.toResponse(row) : null;
  }

  /**
   * Create the BDE org on first save, or update its name + legal info. Creation
   * goes through OrganizationsService so the BDE's ORG_LINE spending entity is
   * provisioned too — never raw-insert the UMBRELLA row.
   */
  async upsert(dto: UpsertBdeInfoDto, user: AuthenticatedUser): Promise<BdeInfoResponse> {
    const existing = await this.findUmbrellaOrNull();

    if (!existing) {
      const created = await this.organizations.create(
        {
          name: dto.name?.trim() || DEFAULT_BDE_NAME,
          type: OrganizationType.UMBRELLA,
          contactEmail: dto.contactEmail || undefined,
          legalInfo: this.mergeLegalInfo({}, dto),
        },
        user.sub,
      );
      return this.toResponse(created);
    }

    const set: { legalInfo: OrganizationLegalInfo; updatedAt: Date; name?: string } = {
      legalInfo: this.mergeLegalInfo(existing.legalInfo ?? {}, dto),
      updatedAt: new Date(),
    };
    if (dto.name?.trim()) set.name = dto.name.trim();

    const [updated] = await this.db
      .update(organizations)
      .set(set)
      .where(eq(organizations.id, existing.id))
      .returning();
    return this.toResponse(updated);
  }

  private mergeLegalInfo(
    base: OrganizationLegalInfo,
    dto: UpsertBdeInfoDto,
  ): OrganizationLegalInfo {
    return {
      ...base,
      ...(dto.address !== undefined && { address: dto.address || undefined }),
      ...(dto.postalCode !== undefined && { postalCode: dto.postalCode || undefined }),
      ...(dto.city !== undefined && { city: dto.city || undefined }),
      ...(dto.siren !== undefined && { siren: dto.siren || undefined }),
      ...(dto.siret !== undefined && { siret: dto.siret || undefined }),
      ...(dto.rna !== undefined && { rna: dto.rna || undefined }),
      ...(dto.formeJuridique !== undefined && { formeJuridique: dto.formeJuridique || undefined }),
      ...(dto.contactPhone !== undefined && { contactPhone: dto.contactPhone || undefined }),
      ...(dto.contactEmail !== undefined && { contactEmail: dto.contactEmail || undefined }),
    };
  }

  private toResponse(row: Organization): BdeInfoResponse {
    return {
      organizationId: row.id,
      name: row.name,
      contactEmail: row.contactEmail,
      legalInfo: row.legalInfo ?? {},
    };
  }

  private async findUmbrellaOrNull(): Promise<Organization | null> {
    const [row] = await this.db
      .select()
      .from(organizations)
      .where(and(eq(organizations.type, "UMBRELLA"), isNull(organizations.deletedAt)))
      .limit(1);
    return row ?? null;
  }
}
