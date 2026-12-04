import { Logger } from "@nestjs/common";
import type { ThrottlerStorage } from "@nestjs/throttler";
import { ThrottlerStorageRedisService } from "@nest-lab/throttler-storage-redis";

type ThrottlerRecord = Awaited<ReturnType<ThrottlerStorage["increment"]>>;

const ALLOW: ThrottlerRecord = {
  totalHits: 0,
  timeToExpire: 0,
  isBlocked: false,
  timeToBlockExpire: 0,
};

/**
 * Rate-limit counters that FAIL OPEN: when the store errors, the request is let
 * through unthrottled instead of failing or waiting.
 *
 * Rate limiting protects the API; it must not be the thing that takes it down.
 * Measured before this existed: deleting the Redis pod stalled every request
 * until Redis was back (up to ~20 s), because ioredis queues commands while it
 * reconnects. The trade-off is an unthrottled window for as long as Redis is
 * down, logged once on the way down and once on the way back.
 */
export class FailOpenThrottlerStorage implements ThrottlerStorage {
  private readonly logger = new Logger("Throttler");
  private failing = false;

  constructor(private readonly inner: ThrottlerStorage) {}

  async increment(...args: Parameters<ThrottlerStorage["increment"]>): Promise<ThrottlerRecord> {
    try {
      const record = await this.inner.increment(...args);
      if (this.failing) {
        this.failing = false;
        this.logger.log("Counter store is back, rate limiting resumed");
      }
      return record;
    } catch (err) {
      if (!this.failing) {
        this.failing = true;
        this.logger.warn(
          `Counter store unavailable, rate limiting is OFF until it is back: ${String(err)}`,
        );
      }
      return ALLOW;
    }
  }
}

/** Redis-backed counters that answer within `commandTimeout` ms or fail open. */
export function redisThrottlerStorage(url: string): ThrottlerStorage {
  const redis = new ThrottlerStorageRedisService(url, {
    // Reject at once while disconnected instead of queueing until reconnect,
    // and bound a command sent on a connection that died silently.
    enableOfflineQueue: false,
    commandTimeout: 200,
  });
  // Without a listener ioredis prints "Unhandled error event" on every
  // reconnect attempt; the wrapper already logs the outage once.
  redis.redis.on("error", () => undefined);
  return new FailOpenThrottlerStorage(redis);
}
