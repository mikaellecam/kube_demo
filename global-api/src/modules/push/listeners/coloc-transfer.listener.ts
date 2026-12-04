import { Injectable, Logger } from "@nestjs/common";
import { OnEvent } from "@nestjs/event-emitter";
import {
  COLOC_TRANSFER_REQUESTED,
  type ColocTransferRequestedPayload,
} from "@common/events/application.events";
import { PushSenderService } from "../services/push-sender.service";

/**
 * Tells a student that someone wants to hand them a coloc (GENERAL-143). Not
 * gated on a notification preference: it is a personal request waiting on
 * their answer, not a broadcast they can opt out of. The app opens "Ma coloc"
 * on tap through `colocTransferId`.
 */
@Injectable()
export class ColocTransferPushListener {
  private readonly logger = new Logger(ColocTransferPushListener.name);

  constructor(private readonly pushSender: PushSenderService) {}

  @OnEvent(COLOC_TRANSFER_REQUESTED)
  onRequested(p: ColocTransferRequestedPayload): void {
    void this.pushSender
      .sendToStudents([p.toStudentId], {
        title: "Une coloc pour toi",
        body: `${p.fromName} veut te transférer la coloc « ${p.colocName} ». Ouvre l'appli pour répondre.`,
        data: { colocTransferId: p.transferId },
      })
      .catch((err) => this.logger.error("Coloc transfer push failed", err as Error));
  }
}
