import { Injectable, Logger } from "@nestjs/common";
import { OnEvent } from "@nestjs/event-emitter";
import {
  TREASURY_REQUEST_APPROVED,
  type TreasuryRequestEventPayload,
} from "@common/events/treasury.events";
import { TransactionsService } from "../services/transactions.service";
import { TreasuryRequestsService } from "@modules/treasury/requests/services/treasury-requests.service";

/**
 * Turns an approved A&C **income declaration** into an INCOME transaction.
 *
 * Spend requests are deliberately ignored: approving one authorises a future
 * spend, it does not move money. Writing a transaction for it would inflate the
 * club's expenses for something that may never happen — the real spend arrives
 * later as an NDF or a BDE-entered row.
 */
@Injectable()
export class TreasuryRequestApprovedListener {
  private readonly logger = new Logger(TreasuryRequestApprovedListener.name);

  constructor(
    private readonly transactions: TransactionsService,
    private readonly requests: TreasuryRequestsService,
  ) {}

  @OnEvent(TREASURY_REQUEST_APPROVED)
  async handle(payload: TreasuryRequestEventPayload): Promise<void> {
    if (payload.kind !== "INCOME_DECLARATION") return;

    this.logger.log(
      `Income declaration ${payload.requestId} approved — creating INCOME transaction`,
    );
    const tx = await this.transactions.createFromTreasuryRequest({
      requestId: payload.requestId,
      orgId: payload.orgId,
      spendingEntityId: payload.spendingEntityId,
      label: payload.label,
      amount: payload.amount,
      occurredOn: payload.occurredOn,
      paymentMethod: payload.paymentMethod,
      createdBy: payload.actorUserId,
    });
    if (tx) await this.requests.attachTransaction(payload.requestId, tx.id);
  }
}
