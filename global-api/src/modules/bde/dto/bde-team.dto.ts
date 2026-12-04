/** One member shown on a team card (resolved from the pôle's student + role). */
export interface BdeTeamMemberDto {
  id: string;
  firstName: string;
  lastName: string;
  /** Role name (e.g. "Président", "Trésorier"). */
  role: string;
  /** Role display order within the pôle. */
  roleSort: number;
}

/** One pôle/bureau as a team block on the "Découvre l'équipe BDE" screen. */
export interface BdeTeamDto {
  id: string;
  name: string;
  slug: string;
  isBureau: boolean;
  /** Team photo (relative `/api/...` URL) or null. */
  photoUrl: string | null;
  /** Mandate year the member list reflects (e.g. "2025-2026"). */
  mandateYear: string;
  members: BdeTeamMemberDto[];
}
