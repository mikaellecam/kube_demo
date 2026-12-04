/**
 * The shotgun history: every change to a published list, who made it and when.
 * Visible to everyone who can see the event, partly as a deterrent.
 *
 * Stored in `audit_logs` (entityType `event_shotgun`, entityId = the event), so
 * it inherits the impersonation attribution (`impersonatedBy`) for free. The
 * student names are copied in at write time: the entry must keep saying who it
 * was about even if the fiche is later renamed or archived.
 */
export const SHOTGUN_HISTORY_ENTITY = "event_shotgun";

export interface StudentRef {
  id: string;
  name: string;
}

export type ShotgunChange =
  | { kind: "PUBLISHED"; confirmed: number; waitlisted: number }
  | { kind: "EXCLUDED"; student: StudentRef }
  | { kind: "REINSTATED"; student: StudentRef; status: string }
  | { kind: "SWAPPED"; out: StudentRef; in: StudentRef }
  /** Automatic: a freed spot went to the head of the waitlist. */
  | { kind: "PROMOTED"; students: StudentRef[] }
  /** A student left after publication (before it, the cancelled tab is enough). */
  | { kind: "CANCELLED"; student: StudentRef };

export type ShotgunHistoryEntry = ShotgunChange & {
  id: string;
  at: Date;
  /** Who did it. For PROMOTED, whoever freed the spot. */
  actorName: string | null;
  /** The real BDI when the change was made while impersonating `actorName`. */
  impersonatorName: string | null;
};
