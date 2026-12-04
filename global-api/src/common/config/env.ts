/**
 * Environment reads that treat a BLANK value as unset.
 *
 * `process.env.X ?? "default"` is a trap for anything configured through a
 * `.env` file. `??` only falls back on `null`/`undefined`, but a `.env` line
 * written as `X=` — which is exactly how `.env.example` documents an optional
 * setting, and therefore how people copy it — yields the empty string. The
 * fallback is skipped and the empty value flows onward.
 *
 * That is not theoretical: `AUTH_IP_HEADER=` produced
 * `ipAddressHeaders: [""]`, and better-auth's `headers.get("")` threw
 * `TypeError: Invalid header name: ''` from inside its request pipeline —
 * crashing the API process on every sign-in attempt.
 *
 * Blank is also whitespace: `X= ` is just as unset as `X=`.
 */

/** The variable's value, or `fallback` when unset or blank. */
export function envOr(key: string, fallback: string): string {
  const raw = process.env[key];
  const trimmed = raw?.trim();
  return trimmed ? trimmed : fallback;
}

/** The variable's value, or `undefined` when unset or blank. */
export function envOptional(key: string): string | undefined {
  const trimmed = process.env[key]?.trim();
  return trimmed ? trimmed : undefined;
}

/**
 * A comma-separated list, blanks removed. Returns `fallback` when the variable
 * is unset or blank, so an empty list can never silently mean "nothing".
 */
export function envList(key: string, fallback: string[]): string[] {
  const raw = envOptional(key);
  if (!raw) return fallback;
  const items = raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return items.length > 0 ? items : fallback;
}

/** An integer setting, falling back when unset, blank or unparseable. */
export function envInt(key: string, fallback: number): number {
  const raw = envOptional(key);
  if (raw === undefined) return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : fallback;
}
