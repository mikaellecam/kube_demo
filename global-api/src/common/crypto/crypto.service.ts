import { Injectable, InternalServerErrorException } from "@nestjs/common";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

const PREFIX = "enc:v1:";
const ALGO = "aes-256-gcm";

/**
 * Application-level field encryption for sensitive PII (e.g. IBANs) stored at
 * rest. AES-256-GCM with a per-value random IV; the auth tag guards integrity.
 *
 * Ciphertext is a self-describing string: `enc:v1:<ivB64>:<tagB64>:<ctB64>`.
 * `decrypt()` passes through values not in this format, so rows written before
 * encryption was introduced (legacy plaintext) keep working without a
 * destructive backfill.
 *
 * Key: FIELD_ENCRYPTION_KEY env var — base64-encoded 32 bytes (256-bit).
 * Generate one with: `openssl rand -base64 32`.
 */
@Injectable()
export class CryptoService {
  private readonly key: Buffer;

  constructor() {
    const raw = process.env.FIELD_ENCRYPTION_KEY;
    if (!raw) {
      throw new Error("FIELD_ENCRYPTION_KEY is required (base64-encoded 32 bytes)");
    }
    const key = Buffer.from(raw, "base64");
    if (key.length !== 32) {
      throw new Error("FIELD_ENCRYPTION_KEY must decode to exactly 32 bytes (256-bit)");
    }
    this.key = key;
  }

  isEncrypted(value: string | null | undefined): boolean {
    return typeof value === "string" && value.startsWith(PREFIX);
  }

  encrypt(plaintext: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv(ALGO, this.key, iv);
    const ct = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
    const tag = cipher.getAuthTag();
    return `${PREFIX}${iv.toString("base64")}:${tag.toString("base64")}:${ct.toString("base64")}`;
  }

  /** Decrypt a value produced by `encrypt`. Legacy/plaintext values pass through. */
  decrypt(value: string): string {
    if (!this.isEncrypted(value)) return value;
    const parts = value.split(":"); // ["enc","v1",iv,tag,ct] — base64 has no ":"
    if (parts.length !== 5 || !parts[2] || !parts[3] || !parts[4]) {
      throw new InternalServerErrorException("Malformed encrypted field");
    }
    try {
      const iv = Buffer.from(parts[2], "base64");
      const tag = Buffer.from(parts[3], "base64");
      const ct = Buffer.from(parts[4], "base64");
      const decipher = createDecipheriv(ALGO, this.key, iv);
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(ct), decipher.final()]).toString("utf8");
    } catch {
      // Wrong key (e.g. after a key rotation) or corrupted ciphertext — fail
      // cleanly instead of leaking crypto internals via an unhandled 500.
      throw new InternalServerErrorException("Unable to decrypt stored field");
    }
  }

  /** Mask an IBAN to its last 4 chars, e.g. "•••• 3210". */
  maskIban(iban: string): string {
    const compact = iban.replace(/\s+/g, "");
    if (compact.length <= 4) return compact;
    return `•••• ${compact.slice(-4)}`;
  }
}
