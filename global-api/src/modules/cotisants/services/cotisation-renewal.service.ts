import { Inject, Injectable } from "@nestjs/common";
import { eq } from "drizzle-orm";
import { DATABASE_CONNECTION, type Database } from "@common/database/database.module";
import { cotisationRenewal, type CotisationRenewal } from "../entities/cotisation-renewal.schema";
import {
  type CotisationRenewalDto,
  type UpdateCotisationRenewalDto,
} from "../dto/cotisation-renewal.dto";

/**
 * Owns the singleton `cotisation_renewal` content. `get()` returns the single row
 * (or sensible defaults if none authored yet); `update()` upserts it. Persistence
 * only — auth is enforced by the controllers.
 */
@Injectable()
export class CotisationRenewalService {
  constructor(@Inject(DATABASE_CONNECTION) private readonly db: Database) {}

  private toDto(row: CotisationRenewal | undefined): CotisationRenewalDto {
    return {
      title: row?.title ?? "",
      body: row?.body ?? "",
      onlinePaymentEnabled: row?.onlinePaymentEnabled ?? false,
      onlinePaymentUrl: row?.onlinePaymentUrl ?? null,
      onlinePaymentLabel: row?.onlinePaymentLabel ?? null,
    };
  }

  async get(): Promise<CotisationRenewalDto> {
    const [row] = await this.db.select().from(cotisationRenewal).limit(1);
    return this.toDto(row);
  }

  async update(dto: UpdateCotisationRenewalDto, userSub: string): Promise<CotisationRenewalDto> {
    const values = {
      ...(dto.title !== undefined && { title: dto.title }),
      ...(dto.body !== undefined && { body: dto.body }),
      ...(dto.onlinePaymentEnabled !== undefined && {
        onlinePaymentEnabled: dto.onlinePaymentEnabled,
      }),
      ...(dto.onlinePaymentUrl !== undefined && { onlinePaymentUrl: dto.onlinePaymentUrl || null }),
      ...(dto.onlinePaymentLabel !== undefined && {
        onlinePaymentLabel: dto.onlinePaymentLabel || null,
      }),
      updatedBy: userSub,
      updatedAt: new Date(),
    };

    const [existing] = await this.db
      .select({ id: cotisationRenewal.id })
      .from(cotisationRenewal)
      .limit(1);
    if (existing) {
      const [updated] = await this.db
        .update(cotisationRenewal)
        .set(values)
        .where(eq(cotisationRenewal.id, existing.id))
        .returning();
      return this.toDto(updated);
    }
    const [created] = await this.db.insert(cotisationRenewal).values(values).returning();
    return this.toDto(created);
  }
}
