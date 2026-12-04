import { normalizeName } from "@common/text/name-normalize";

/**
 * The diff, with no Nest and no database in it.
 *
 * Kept pure so the spec can drive every finding from a fixture instead of
 * standing up a schema. Everything that touches Postgres or the filesystem
 * lives in `vault-recon.service.ts`; this file only knows two lists and the
 * rules for comparing them.
 */

/** Vaultwarden's `users_organizations.atype`. */
export const VAULT_ROLE = { OWNER: 0, ADMIN: 1, USER: 2, MANAGER: 3 } as const;

/**
 * Vaultwarden's `users_organizations.status`. REVOKED is -1 and matters: a
 * revoked member still has a row, but no access, so counting them as members
 * would both inflate the owner count (hiding a SINGLE_OWNER) and report people
 * who were already removed properly.
 */
export const VAULT_STATUS = { REVOKED: -1, INVITED: 0, ACCEPTED: 1, CONFIRMED: 2 } as const;

/** One `users_organizations` row, flattened by the exporter. Metadata only. */
export interface VaultMembershipRow {
  orgName: string;
  email: string;
  userName: string;
  atype: number;
  status: number;
  enabled: boolean;
  createdAt: string;
  lastActive: string | null;
}

/** What the nightly exporter writes. */
export interface VaultExport {
  generatedAt: string;
  memberships: VaultMembershipRow[];
  /** Coffres that exist with nobody in them at all. */
  emptyOrgs: string[];
  /** Accounts holding no membership anywhere: the personal-vault-only population. */
  accountsWithoutOrg: number;
}

/** A person on an organization's current roster, with every address we know. */
export interface RosterPerson {
  studentId: string;
  name: string;
  emails: string[];
  /** Free-text role, e.g. "Président". Null for a plain member. */
  roleInOrg: string | null;
  /** Whether this person holds a bureau post worth chasing a vault account for. */
  isOfficer: boolean;
}

export interface PlatformOrg {
  id: string;
  name: string;
}

export type VaultFindingKind =
  | "SINGLE_OWNER"
  | "NO_BREAK_GLASS"
  | "STALE_MEMBER"
  | "MISSING_ACCOUNT"
  | "PENDING_INVITE"
  | "UNMATCHED_ORG"
  | "INACTIVE_ACCOUNT";

export interface VaultFinding {
  kind: VaultFindingKind;
  orgId: string | null;
  vaultOrgName: string;
  email: string | null;
  personName: string | null;
  detail: Record<string, unknown>;
}

export interface ReconInput {
  export: VaultExport;
  orgs: PlatformOrg[];
  /** Current roster per platform organization id. */
  rosters: Map<string, RosterPerson[]>;
  /** The BDE break-glass account. Undefined disables the NO_BREAK_GLASS check. */
  breakGlassEmail?: string;
  now: Date;
  /** An invitation older than this and still unaccepted is a finding. */
  pendingInviteDays?: number;
}

const DEFAULT_PENDING_INVITE_DAYS = 30;
const DAY_MS = 86_400_000;

/** Addresses are compared case-insensitively and nothing else. */
function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

/**
 * The two critical kinds, which the run row counts separately and the dashboard
 * leads with. Both describe a coffre that is one departure from unrecoverable.
 */
export const CRITICAL_KINDS: ReadonlySet<VaultFindingKind> = new Set<VaultFindingKind>([
  "SINGLE_OWNER",
  "NO_BREAK_GLASS",
]);

export function computeFindings(input: ReconInput): VaultFinding[] {
  const { orgs, rosters, breakGlassEmail, now } = input;
  const pendingDays = input.pendingInviteDays ?? DEFAULT_PENDING_INVITE_DAYS;
  const breakGlass = breakGlassEmail ? normalizeEmail(breakGlassEmail) : undefined;

  // Organizations are joined BY NAME, which the runbook already requires to be
  // identical on both sides (Étape 2). A rename therefore surfaces as
  // UNMATCHED_ORG rather than silently dropping that coffre from the report,
  // so the join repairs its own drift instead of failing quietly.
  const orgByName = new Map<string, PlatformOrg>();
  for (const org of orgs) orgByName.set(normalizeName(org.name), org);

  const byVaultOrg = new Map<string, VaultMembershipRow[]>();
  for (const row of input.export.memberships) {
    const list = byVaultOrg.get(row.orgName);
    if (list) list.push(row);
    else byVaultOrg.set(row.orgName, [row]);
  }
  // A coffre with nobody in it is still a coffre, and it is the most alarming
  // shape of all, so it must reach the SINGLE_OWNER check rather than be absent.
  for (const name of input.export.emptyOrgs) {
    if (!byVaultOrg.has(name)) byVaultOrg.set(name, []);
  }

  const findings: VaultFinding[] = [];

  for (const [vaultOrgName, rows] of byVaultOrg) {
    const org = orgByName.get(normalizeName(vaultOrgName)) ?? null;
    const orgId = org?.id ?? null;

    if (!org) {
      findings.push({
        kind: "UNMATCHED_ORG",
        orgId: null,
        vaultOrgName,
        email: null,
        personName: null,
        detail: { memberCount: rows.length },
      });
    }

    // Revoked rows carry no access. Excluding them here is what keeps the owner
    // count honest and stops a properly removed member being reported as stale.
    const active = rows.filter((r) => r.status !== VAULT_STATUS.REVOKED);

    const confirmedOwners = active.filter(
      (r) => r.atype === VAULT_ROLE.OWNER && r.status === VAULT_STATUS.CONFIRMED,
    );

    if (confirmedOwners.length < 2) {
      findings.push({
        kind: "SINGLE_OWNER",
        orgId,
        vaultOrgName,
        email: null,
        personName: null,
        detail: {
          confirmedOwners: confirmedOwners.length,
          owners: confirmedOwners.map((o) => o.email),
        },
      });
    }

    if (breakGlass && !confirmedOwners.some((o) => normalizeEmail(o.email) === breakGlass)) {
      findings.push({
        kind: "NO_BREAK_GLASS",
        orgId,
        vaultOrgName,
        email: breakGlassEmail ?? null,
        personName: null,
        detail: { confirmedOwners: confirmedOwners.map((o) => o.email) },
      });
    }

    const roster = orgId ? (rosters.get(orgId) ?? []) : [];
    const rosterEmails = new Set<string>();
    for (const person of roster) {
      for (const email of person.emails) rosterEmails.add(normalizeEmail(email));
    }

    for (const row of active) {
      const email = normalizeEmail(row.email);

      if (row.status === VAULT_STATUS.INVITED) {
        const ageDays = (now.getTime() - new Date(row.createdAt).getTime()) / DAY_MS;
        if (ageDays > pendingDays) {
          findings.push({
            kind: "PENDING_INVITE",
            orgId,
            vaultOrgName,
            email: row.email,
            personName: row.userName,
            detail: { invitedDaysAgo: Math.floor(ageDays) },
          });
        }
        // An unaccepted invitation is not yet an account in any meaningful
        // sense, so it is neither stale nor inactive. Stop here.
        continue;
      }

      if (!row.enabled || row.lastActive === null) {
        findings.push({
          kind: "INACTIVE_ACCOUNT",
          orgId,
          vaultOrgName,
          email: row.email,
          personName: row.userName,
          detail: { enabled: row.enabled, lastActive: row.lastActive },
        });
      }

      // The break-glass account is deliberately not on anybody's roster.
      if (breakGlass && email === breakGlass) continue;

      if (orgId && !rosterEmails.has(email)) {
        findings.push({
          kind: "STALE_MEMBER",
          orgId,
          vaultOrgName,
          email: row.email,
          personName: row.userName,
          detail: { role: row.atype, lastActive: row.lastActive },
        });
      }
    }

    // Only for coffres that exist. An association with no coffre at all is not
    // missing anything, and reporting one line per officer per association
    // without a vault would bury everything above.
    if (orgId) {
      const inCoffre = new Set(active.map((r) => normalizeEmail(r.email)));
      for (const person of roster) {
        if (!person.isOfficer) continue;
        if (person.emails.some((e) => inCoffre.has(normalizeEmail(e)))) continue;
        findings.push({
          kind: "MISSING_ACCOUNT",
          orgId,
          vaultOrgName,
          email: person.emails[0] ?? null,
          personName: person.name,
          detail: { role: person.roleInOrg },
        });
      }
    }
  }

  return findings;
}

/** Per-kind tallies for the run row, so the list page needs no aggregate. */
export function summarize(findings: VaultFinding[]): Record<VaultFindingKind, number> {
  const out = {
    SINGLE_OWNER: 0,
    NO_BREAK_GLASS: 0,
    STALE_MEMBER: 0,
    MISSING_ACCOUNT: 0,
    PENDING_INVITE: 0,
    UNMATCHED_ORG: 0,
    INACTIVE_ACCOUNT: 0,
  } satisfies Record<VaultFindingKind, number>;
  for (const f of findings) out[f.kind] += 1;
  return out;
}
