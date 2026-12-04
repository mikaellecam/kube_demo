import { Transform } from "class-transformer";

/**
 * A boolean that arrives as text: `?reconciled=false`, or a multipart field.
 *
 * Reads the RAW value off `obj` instead of the `value` class-transformer hands
 * in, and that is the whole point of this decorator existing.
 *
 * The global ValidationPipe runs with `enableImplicitConversion: true`, which
 * coerces each property against its declared type BEFORE any `@Transform`
 * runs. For a `boolean` that coercion is `!!raw`, and `!!"false"` is `true`,
 * so a transform written against `value` never sees the string it was meant to
 * read: both "true" and "false" reach it as `true`. Every `?flag=false` filter
 * in the API was therefore answering the opposite question — the reconciliation
 * drawer offered the lines already rapprochées and hid every line still owing
 * work, which is a bug that reads as missing data rather than as an inverted
 * filter.
 *
 * `undefined` for an absent or empty value, so `@IsOptional()` still skips it
 * and a `query.flag !== undefined` check still means "the caller asked".
 */
export function BooleanQuery(): PropertyDecorator {
  return Transform(({ obj, key }: { obj: Record<string, unknown>; key: string }) => {
    const raw = obj?.[key];
    if (raw === undefined || raw === null || raw === "") return undefined;
    return raw === true || raw === "true" || raw === "1";
  });
}
