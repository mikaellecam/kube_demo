import { Injectable, Logger } from "@nestjs/common";
import { Expo, type ExpoPushMessage, type ExpoPushTicket } from "expo-server-sdk";
import { PushDevicesService } from "./push-devices.service";

export interface PushPayload {
  title: string;
  body: string;
  data?: Record<string, unknown>;
}

/**
 * Sends Expo push notifications. Chunks at 100, processes ticket-level errors,
 * does a best-effort receipts pass, and prunes tokens Expo reports as
 * `DeviceNotRegistered`. `EXPO_ACCESS_TOKEN` is optional (enhanced security);
 * without it sends still work in dev/staging.
 */
@Injectable()
export class PushSenderService {
  private readonly logger = new Logger(PushSenderService.name);
  private readonly expo = new Expo(
    process.env.EXPO_ACCESS_TOKEN ? { accessToken: process.env.EXPO_ACCESS_TOKEN } : {},
  );

  constructor(private readonly devices: PushDevicesService) {}

  async sendToStudents(
    studentIds: string[],
    payload: PushPayload,
  ): Promise<{ sent: number; failed: number }> {
    if (studentIds.length === 0) return { sent: 0, failed: 0 };
    const tokens = (await this.devices.getActiveTokensForStudents(studentIds)).filter((t) =>
      Expo.isExpoPushToken(t),
    );
    return this.sendToTokens(tokens, payload);
  }

  private async sendToTokens(
    tokens: string[],
    payload: PushPayload,
  ): Promise<{ sent: number; failed: number }> {
    if (tokens.length === 0) return { sent: 0, failed: 0 };
    const messages: ExpoPushMessage[] = tokens.map((to) => ({
      to,
      title: payload.title,
      body: payload.body,
      data: payload.data ?? {},
      sound: "default",
    }));

    let sent = 0;
    let failed = 0;
    const receiptToToken = new Map<string, string>();

    for (const chunk of this.expo.chunkPushNotifications(messages)) {
      let tickets: ExpoPushTicket[] = [];
      try {
        tickets = await this.expo.sendPushNotificationsAsync(chunk);
      } catch (err) {
        this.logger.error(`Expo send failed for a chunk of ${chunk.length}`, err as Error);
        failed += chunk.length;
        continue;
      }
      tickets.forEach((ticket, i) => {
        const to = chunk[i]?.to;
        const token = Array.isArray(to) ? to[0] : to;
        if (ticket.status === "ok") {
          sent += 1;
          if (token) receiptToToken.set(ticket.id, token);
        } else {
          failed += 1;
          // Surface WHY a push was rejected — otherwise campaigns just show
          // `FAILED` with no clue (e.g. "InvalidCredentials" when the FCM V1 key
          // isn't uploaded to the Expo project).
          this.logger.warn(
            `Push ticket error${ticket.details?.error ? ` [${ticket.details.error}]` : ""}: ${ticket.message ?? "unknown"}`,
          );
          if (token && ticket.details?.error === "DeviceNotRegistered") {
            void this.devices.disableToken(token);
          }
        }
      });
    }

    await this.pruneFromReceipts(receiptToToken);
    return { sent, failed };
  }

  /** Best-effort: receipts may not be ready immediately — pruning is opportunistic. */
  private async pruneFromReceipts(receiptToToken: Map<string, string>): Promise<void> {
    const ids = [...receiptToToken.keys()];
    if (ids.length === 0) return;
    try {
      for (const chunk of this.expo.chunkPushNotificationReceiptIds(ids)) {
        const receipts = await this.expo.getPushNotificationReceiptsAsync(chunk);
        for (const [receiptId, receipt] of Object.entries(receipts)) {
          if (receipt.status === "error" && receipt.details?.error === "DeviceNotRegistered") {
            const token = receiptToToken.get(receiptId);
            if (token) void this.devices.disableToken(token);
          }
        }
      }
    } catch (err) {
      this.logger.warn(`Push receipts check skipped: ${(err as Error).message}`);
    }
  }
}
