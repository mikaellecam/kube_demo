/**
 * What an event project's activity feed records (GENERAL-164). The services
 * write these through `AuditService.record` themselves instead of `@Audit`: the
 * interceptor stores the request body, and the dashboard sends the whole form on
 * every save, so the feed would read "changed everything" on each edit. Here a
 * row carries only the fields that really changed, as `{ old, new }`.
 */
export const PROJECT_ENTITY = "event_project";
export const TASK_ENTITY = "event_project_task";
export const DOCUMENT_ENTITY = "event_project_document";
export const BLOCK_ENTITY = "event_project_block";
export const SHIFT_ENTITY = "event_project_shift";
export const DEAL_ENTITY = "event_project_vendor_deal";
export const BUDGET_ENTITY = "event_project_budget_line";

export interface FieldChange {
  old: unknown;
  new: unknown;
}

/** Dates compare and log as ISO strings; undefined and null are the same "empty". */
function comparable(value: unknown): unknown {
  return value instanceof Date ? value.toISOString() : (value ?? null);
}

/** `{ field: { old, new } }` for each listed field the patch sets to a different value. */
export function fieldChanges<T extends object>(
  before: T,
  patch: Partial<T>,
  keys: (keyof T & string)[],
): Record<string, FieldChange> {
  const out: Record<string, FieldChange> = {};
  for (const key of keys) {
    if (patch[key] === undefined) continue;
    const old = comparable(before[key]);
    const next = comparable(patch[key]);
    if (JSON.stringify(old) !== JSON.stringify(next)) out[key] = { old, new: next };
  }
  return out;
}

/** Who joined and who left a list of people, by name; null when nobody moved. */
export function peopleChange(
  added: string[],
  removed: string[],
  nameOf: Map<string, string>,
): { added: string[]; removed: string[] } | null {
  if (added.length === 0 && removed.length === 0) return null;
  const name = (id: string) => nameOf.get(id) ?? "?";
  return { added: added.map(name), removed: removed.map(name) };
}

/**
 * A row written before GENERAL-164 by `@Audit` holds the raw request body. Keep
 * only the keys shaped like this feed's own, so an old edit reads "a modifié le
 * projet" instead of a dump of every field.
 */
export function feedChanges(action: string, changes: unknown): Record<string, unknown> | null {
  if (!changes || typeof changes !== "object" || Array.isArray(changes)) return null;
  const record = changes as Record<string, unknown>;
  if (action !== "UPDATE") {
    if (typeof record.title !== "string") return null;
    // `written` tells "a rédigé" from "a ajouté" on a document's creation.
    return record.written === true
      ? { title: record.title, written: true }
      : { title: record.title };
  }
  const kept = Object.fromEntries(
    Object.entries(record).filter(
      ([key, value]) =>
        key === "restored" ||
        (value !== null && typeof value === "object" && !Array.isArray(value)),
    ),
  );
  return Object.keys(kept).length > 0 ? kept : null;
}
