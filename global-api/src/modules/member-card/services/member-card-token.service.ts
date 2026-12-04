import { Injectable, Logger, UnauthorizedException } from "@nestjs/common";
import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Short-lived, HMAC-signed member-card token carried in the rotating QR code.
 *
 * The token is `base64url(payload).base64url(sig)` where the payload is a compact
 * `{ v, s: studentId, i: iat, e: exp }` and the signature is HMAC-SHA256 over the
 * exact received `body` segment. It is stateless (no server store): a screenshot
 * only works until `exp`, which is the whole anti-screenshot defense. The payload
 * keys are terse to keep the QR density scannable at high error-correction with a
 * centered logo; there is deliberately no nonce (it buys no security here).
 *
 * Key: MEMBER_CARD_TOKEN_SECRET — hex-encoded 32 bytes, required at boot (the API
 * refuses to start without it). Domain-separated from BETTER_AUTH_SECRET. Must be
 * identical across API replicas. Generate one with: `openssl rand -hex 32`.
 */
const TOKEN_VERSION = 1;
export const MEMBER_CARD_TOKEN_TTL_SECONDS = 30;
export const MEMBER_CARD_TOKEN_REFRESH_MS = 15_000;
/** Small tolerance for clock drift between API replicas on the `iat` check. */
const CLOCK_SKEW_SECONDS = 2;

interface CardTokenPayload {
  v: number;
  s: string;
  i: number;
  e: number;
}

@Injectable()
export class MemberCardTokenService {
  private readonly logger = new Logger(MemberCardTokenService.name);
  private readonly key: Buffer;

  constructor() {
    const raw = process.env.MEMBER_CARD_TOKEN_SECRET;
    if (!raw) {
      throw new Error("MEMBER_CARD_TOKEN_SECRET is required (hex-encoded 32 bytes)");
    }
    const key = Buffer.from(raw, "hex");
    if (key.length !== 32) {
      throw new Error("MEMBER_CARD_TOKEN_SECRET must decode to exactly 32 bytes (64 hex chars)");
    }
    this.key = key;
  }

  mint(
    studentId: string,
    now: Date = new Date(),
  ): { token: string; expiresAt: Date; refreshInMs: number } {
    const iat = Math.floor(now.getTime() / 1000);
    const exp = iat + MEMBER_CARD_TOKEN_TTL_SECONDS;
    const payload: CardTokenPayload = { v: TOKEN_VERSION, s: studentId, i: iat, e: exp };
    const body = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
    const token = `${body}.${this.sign(body)}`;
    return { token, expiresAt: new Date(exp * 1000), refreshInMs: MEMBER_CARD_TOKEN_REFRESH_MS };
  }

  /** Verify a scanned token; returns the studentId or throws a generic 401. */
  verify(token: string, now: Date = new Date()): { studentId: string } {
    if (typeof token !== "string") throw this.reject("not a string");
    const parts = token.split(".");
    if (parts.length !== 2 || !parts[0] || !parts[1]) {
      throw this.reject("malformed (expected `body.signature`)");
    }
    const [body, sig] = parts;

    // Verify the signature over the EXACT received body BEFORE parsing JSON:
    // signing a re-serialized payload would open a canonicalization bypass, and
    // parsing first would feed the JSON parser attacker-controlled input.
    const expected = this.sign(body);
    const provided = Buffer.from(sig, "utf8");
    const wanted = Buffer.from(expected, "utf8");
    if (provided.length !== wanted.length || !timingSafeEqual(provided, wanted)) {
      // By far the most common cause in practice is not forgery: it is a card
      // minted by a DIFFERENT deployment (dev / staging / prod each hold their
      // own MEMBER_CARD_TOKEN_SECRET), i.e. the scanning device and the card
      // are pointed at different APIs. Indistinguishable from the outside, so
      // the log line is the only way to tell.
      throw this.reject("bad signature (forged, or minted by another environment)");
    }

    let payload: unknown;
    try {
      payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
    } catch {
      throw this.reject("payload is not valid JSON");
    }
    if (!isCardTokenPayload(payload)) throw this.reject("payload shape or version mismatch");

    const nowSec = Math.floor(now.getTime() / 1000);
    if (payload.e <= nowSec) throw this.reject(`expired ${nowSec - payload.e}s ago`);
    if (payload.i > nowSec + CLOCK_SKEW_SECONDS) {
      throw this.reject(`future-dated by ${payload.i - nowSec}s (API clock skew)`);
    }
    return { studentId: payload.s };
  }

  private sign(body: string): string {
    return createHmac("sha256", this.key).update(body).digest("base64url");
  }

  private reject(reason: string): UnauthorizedException {
    // A single generic error for bad-signature AND expiry — no oracle. The
    // REASON is logged instead of returned: the client must not be able to
    // distinguish "expired" from "wrong signature" (that is what makes the
    // scanner useless as a probe), but an operator has to be able to, or a
    // rejected card is unexplainable from either end. This log line is the only
    // place the difference exists.
    this.logger.warn(`Member-card token rejected: ${reason}`);
    return new UnauthorizedException({
      code: "INVALID_MEMBER_CARD_TOKEN",
      message: "Carte expirée ou invalide.",
    });
  }
}

function isCardTokenPayload(value: unknown): value is CardTokenPayload {
  if (typeof value !== "object" || value === null) return false;
  const o = value as Record<string, unknown>;
  return (
    o.v === TOKEN_VERSION &&
    typeof o.s === "string" &&
    o.s.length > 0 &&
    typeof o.i === "number" &&
    typeof o.e === "number"
  );
}
