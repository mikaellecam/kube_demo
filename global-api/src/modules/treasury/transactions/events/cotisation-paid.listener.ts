import { Injectable, Logger } from "@nestjs/common";
import { OnEvent } from "@nestjs/event-emitter";
import {
  TREASURY_COTISATION_ARCHIVED,
  TREASURY_COTISATION_PAID,
  type CotisationArchivedPayload,
  type CotisationPaidPayload,
} from "@common/events/treasury.events";
import { CotisationBatchesService } from "../services/cotisation-batches.service";
import { CotisantsService } from "@modules/cotisants/services/cotisants.service";

/**
 * Rolls each recorded cotisation into the open compta détaillée batch for its
 * (payment date, payment method), and takes its weight back out when it is
 * archived.
 *
 * No try/catch by design, matching the sibling listeners: idempotency lives in
 * the service (the partial unique indexes on the batch and on
 * `transactions.sourceType/sourceId`), so a redelivery is safe and a genuine
 * failure should surface rather than be swallowed here. The emitter awaits and
 * logs, so a throw does not lose the cotisation itself.
 */
@Injectable()
export class CotisationPaidListener {
  private readonly logger = new Logger(CotisationPaidListener.name);

  constructor(
    private readonly batches: CotisationBatchesService,
    private readonly cotisants: CotisantsService,
  ) {}

  @OnEvent(TREASURY_COTISATION_PAID)
  async handlePaid(payload: CotisationPaidPayload): Promise<void> {
    const batch = await this.batches.claimBatch({
      cotisantId: payload.cotisantId,
      paidAt: payload.paidAt,
      paymentMethod: payload.paymentMethod,
      amount: payload.amount,
    });
    if (!batch) return;

    // Written through the owning service, not by the treasury module: only
    // CotisantsService writes the `cotisants` table. The link has to land
    // BEFORE the recompute, which sums by `batch_id`.
    await this.cotisants.attachBatch(payload.cotisantId, batch.batchId, batch.transactionId);
    await this.batches.recompute(batch.batchId);

    this.logger.log(
      `Cotisation ${payload.cotisantId} batched into transaction ${batch.transactionId}`,
    );
  }

  @OnEvent(TREASURY_COTISATION_ARCHIVED)
  async handleArchived(payload: CotisationArchivedPayload): Promise<void> {
    await this.batches.removeCotisation(payload);
  }
}
