/**
 * Sealed first-come-first-served allocation for shotgun registrations.
 *
 * This is a pure function — the single source of truth for "who gets a spot".
 * It runs at publish time over the current registrations, so allocation never
 * races live spot-contention: the only ordering key is `registeredAt` (a server
 * timestamp), with the row id as a deterministic tiebreak.
 *
 * CANCELLED and REJECTED registrations are excluded entirely; everyone else is
 * ordered by registration time, the first `capacity` are CONFIRMED and the rest
 * are WAITLISTED.
 *
 * After publication the waitlist keeps moving: `promote` hands every spot freed
 * since (a cancellation, an exclusion, a raised capacity) to its head, in the
 * same order.
 */

/** The subset of a registration row the allocator needs. */
export interface AllocatableRegistration {
  id: string;
  registeredAt: Date;
  status: string;
}

export interface AllocationResult {
  /** Registration ids that win a spot, in FCFS order. */
  confirmed: string[];
  /** Registration ids on the waitlist, in FCFS order. */
  waitlisted: string[];
}

/** Statuses that take part in allocation (the rest are out of the running). */
const ALLOCATABLE = new Set(["REGISTERED", "CONFIRMED", "WAITLISTED"]);

/** FCFS order: registration instant, then id as a deterministic tiebreak. */
function byFcfs(a: AllocatableRegistration, b: AllocatableRegistration): number {
  const ta = a.registeredAt.getTime();
  const tb = b.registeredAt.getTime();
  if (ta !== tb) return ta - tb;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** A capacity as a non-negative integer (anything unusable means no spot). */
function spots(capacity: number): number {
  return Number.isFinite(capacity) ? Math.max(0, Math.trunc(capacity)) : 0;
}

export function allocate(
  registrations: AllocatableRegistration[],
  capacity: number,
): AllocationResult {
  const ordered = registrations.filter((r) => ALLOCATABLE.has(r.status)).sort(byFcfs);
  const cap = spots(capacity);
  return {
    confirmed: ordered.slice(0, cap).map((r) => r.id),
    waitlisted: ordered.slice(cap).map((r) => r.id),
  };
}

/**
 * The WAITLISTED registration ids that take the spots still free on a published
 * shotgun, in FCFS order. Never pushes CONFIRMED past `capacity`, and never
 * demotes anyone when capacity has dropped below it.
 */
export function promote<R extends AllocatableRegistration>(
  registrations: R[],
  capacity: number,
): R[] {
  const confirmed = registrations.filter((r) => r.status === "CONFIRMED").length;
  const free = spots(capacity) - confirmed;
  if (free <= 0) return [];
  return registrations
    .filter((r) => r.status === "WAITLISTED")
    .sort(byFcfs)
    .slice(0, free);
}
