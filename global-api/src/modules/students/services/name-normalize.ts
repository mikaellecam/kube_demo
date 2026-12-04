/**
 * Re-export of the shared helper, kept so the many `./name-normalize` imports
 * inside this module stay put. The implementation lives in `common/text` because
 * other modules need the same normalisation.
 */
export { normalizeName, normalizedFullName } from "@common/text/name-normalize";
