import { Inject, Injectable } from "@nestjs/common";
import { eq } from "drizzle-orm";
import { DATABASE_CONNECTION, type Database } from "@common/database/database.module";
import { bankAccountConfig, type BankAccountConfig } from "../entities/bank-entry.schema";
import { UpsertBankConfigDto } from "../dto/bank-entry.dto";
import type { TreasuryScope } from "@modules/treasury/scope";

/**
 * The opening balance, opening date and account label for ONE set of books.
 *
 * Was a true singleton until migration 0092, which added `ownerOrgId` and a
 * unique index on it so an association running its own books gets its own
 * opening balance. The bank entries running balance starts from
 * `openingBalance` on `openingDate`, per scope.
 *
 * The read-then-write this used to do is gone. Its UPDATE carried no WHERE
 * clause, which was correct while the table held one row and would have
 * rewritten every association's opening balance the moment it held two. The
 * unique index is now the enforcer and `ON CONFLICT` the mechanism, which also
 * closes the race where two first-time saves both saw no existing row.
 */
@Injectable()
export class BankAccountConfigService {
  constructor(@Inject(DATABASE_CONNECTION) private readonly db: Database) {}

  async get(scope: TreasuryScope): Promise<BankAccountConfig | null> {
    const [row] = await this.db
      .select()
      .from(bankAccountConfig)
      .where(eq(bankAccountConfig.ownerOrgId, scope))
      .limit(1);
    return row ?? null;
  }

  async upsert(dto: UpsertBankConfigDto, scope: TreasuryScope): Promise<BankAccountConfig> {
    const [row] = await this.db
      .insert(bankAccountConfig)
      .values({
        ownerOrgId: scope,
        openingBalance: dto.openingBalance.toFixed(2),
        openingDate: dto.openingDate,
        accountLabel: dto.accountLabel,
      })
      .onConflictDoUpdate({
        target: bankAccountConfig.ownerOrgId,
        set: {
          openingBalance: dto.openingBalance.toFixed(2),
          openingDate: dto.openingDate,
          accountLabel: dto.accountLabel,
          // Manual: there is no Drizzle `$onUpdate` anywhere in this repo, so a
          // forgotten stamp leaves the column claiming the row was never edited.
          updatedAt: new Date(),
        },
      })
      .returning();
    return row;
  }
}
