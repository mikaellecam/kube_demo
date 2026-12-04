import { Inject, Injectable } from "@nestjs/common";
import { eq } from "drizzle-orm";
import { DATABASE_CONNECTION, type Database } from "@common/database/database.module";
import { CryptoService } from "@common/crypto/crypto.service";
import {
  reimbursementProfiles,
  type ReimbursementProfile,
} from "../entities/reimbursement-profile.schema";

export interface ReimbursementProfileInput {
  claimantFirstName: string;
  claimantLastName: string;
  address: string;
  postalCode: string;
  city: string;
  iban: string;
}

/** Owner-facing view — the IBAN is decrypted (only ever returned to the owner). */
export type ReimbursementProfileView = ReimbursementProfileInput;

@Injectable()
export class ReimbursementProfilesService {
  constructor(
    @Inject(DATABASE_CONNECTION) private readonly db: Database,
    private readonly crypto: CryptoService,
  ) {}

  private async findRow(userId: string): Promise<ReimbursementProfile | null> {
    const [row] = await this.db
      .select()
      .from(reimbursementProfiles)
      .where(eq(reimbursementProfiles.userId, userId))
      .limit(1);
    return row ?? null;
  }

  /** The owner's saved details with the IBAN decrypted, or null if none yet. */
  async getForOwner(userId: string): Promise<ReimbursementProfileView | null> {
    const row = await this.findRow(userId);
    if (!row) return null;
    return {
      claimantFirstName: row.claimantFirstName,
      claimantLastName: row.claimantLastName,
      address: row.address,
      postalCode: row.postalCode,
      city: row.city,
      iban: this.crypto.decrypt(row.ibanEncrypted),
    };
  }

  /** Create or update the user's saved reimbursement details (IBAN encrypted). */
  async upsert(userId: string, input: ReimbursementProfileInput): Promise<void> {
    const set = {
      claimantFirstName: input.claimantFirstName,
      claimantLastName: input.claimantLastName,
      address: input.address,
      postalCode: input.postalCode,
      city: input.city,
      ibanEncrypted: this.crypto.encrypt(input.iban),
      updatedAt: new Date(),
    };
    await this.db
      .insert(reimbursementProfiles)
      .values({ userId, ...set })
      .onConflictDoUpdate({ target: reimbursementProfiles.userId, set });
  }
}
