import { describe, expect, it } from "vitest";
import type { ThrottlerStorage } from "@nestjs/throttler";
import { FailOpenThrottlerStorage } from "./fail-open-storage";

const blocked = { totalHits: 11, timeToExpire: 5, isBlocked: true, timeToBlockExpire: 5 };

describe("FailOpenThrottlerStorage", () => {
  it("passes the store's answer through while the store works", async () => {
    const storage = new FailOpenThrottlerStorage({ increment: () => Promise.resolve(blocked) });
    await expect(storage.increment("k", 10_000, 10, 10_000, "ip-burst")).resolves.toEqual(blocked);
  });

  it("lets the request through when the store fails, then recovers", async () => {
    let down = true;
    const inner: ThrottlerStorage = {
      increment: () =>
        down ? Promise.reject(new Error("Connection is closed.")) : Promise.resolve(blocked),
    };
    const storage = new FailOpenThrottlerStorage(inner);

    const record = await storage.increment("k", 10_000, 10, 10_000, "ip-burst");
    expect(record.isBlocked).toBe(false);
    expect(record.totalHits).toBe(0);

    down = false;
    await expect(storage.increment("k", 10_000, 10, 10_000, "ip-burst")).resolves.toEqual(blocked);
  });
});
