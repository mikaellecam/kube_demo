import { describe, expect, it } from "vitest";
import {
  computeFindings,
  summarize,
  VAULT_ROLE,
  VAULT_STATUS,
  type PlatformOrg,
  type RosterPerson,
  type VaultExport,
  type VaultMembershipRow,
} from "./vault-recon.logic";

/**
 * The reconciliation diff, driven from fixtures.
 *
 * What is pinned, in order of why it exists: a coffre with two confirmed owners
 * raises NO SINGLE_OWNER (the false positive that would make the report ignored),
 * a coffre with one does, revoked rows never count towards either, and the org
 * join fails loudly as UNMATCHED_ORG rather than dropping the coffre.
 */

const NOW = new Date("2026-09-18T10:00:00Z");
const ORG: PlatformOrg = { id: "org-1", name: "Caribou Game Club" };

const member = (over: Partial<VaultMembershipRow> = {}): VaultMembershipRow => ({
  orgName: "Caribou Game Club",
  email: "membre@gmail.com",
  userName: "Membre",
  atype: VAULT_ROLE.USER,
  status: VAULT_STATUS.CONFIRMED,
  enabled: true,
  createdAt: "2026-01-01T00:00:00Z",
  lastActive: "2026-09-17T00:00:00Z",
  ...over,
});

const owner = (email: string, over: Partial<VaultMembershipRow> = {}) =>
  member({ email, atype: VAULT_ROLE.OWNER, status: VAULT_STATUS.CONFIRMED, ...over });

const person = (over: Partial<RosterPerson> = {}): RosterPerson => ({
  studentId: "stu-1",
  name: "Léa Martin",
  emails: ["lea@gmail.com"],
  roleInOrg: null,
  isOfficer: false,
  ...over,
});

const exportOf = (memberships: VaultMembershipRow[], emptyOrgs: string[] = []): VaultExport => ({
  generatedAt: "2026-09-18T03:00:00Z",
  memberships,
  emptyOrgs,
  accountsWithoutOrg: 0,
});

function run(
  memberships: VaultMembershipRow[],
  opts: {
    roster?: RosterPerson[];
    orgs?: PlatformOrg[];
    breakGlassEmail?: string;
    emptyOrgs?: string[];
  } = {},
) {
  return computeFindings({
    export: exportOf(memberships, opts.emptyOrgs),
    orgs: opts.orgs ?? [ORG],
    rosters: new Map([[ORG.id, opts.roster ?? []]]),
    breakGlassEmail: opts.breakGlassEmail,
    now: NOW,
  });
}

const kinds = (findings: { kind: string }[]) => findings.map((f) => f.kind);

describe("vault reconciliation, owner safety", () => {
  it("raises nothing for a coffre with two confirmed owners", () => {
    const findings = run([owner("secours@bde-insa-hdf.com"), owner("president@gmail.com")]).filter(
      (f) => f.kind === "SINGLE_OWNER",
    );
    expect(findings).toEqual([]);
  });

  it("raises SINGLE_OWNER for a coffre with one confirmed owner", () => {
    const findings = run([owner("president@gmail.com")]);
    expect(kinds(findings)).toContain("SINGLE_OWNER");
    const single = findings.find((f) => f.kind === "SINGLE_OWNER");
    expect(single?.detail).toMatchObject({ confirmedOwners: 1 });
    expect(single?.orgId).toBe("org-1");
  });

  it("does not count an INVITED owner as a confirmed one", () => {
    const findings = run([
      owner("secours@bde-insa-hdf.com"),
      owner("nouveau@gmail.com", { status: VAULT_STATUS.INVITED }),
    ]);
    expect(kinds(findings)).toContain("SINGLE_OWNER");
  });

  it("does not count a REVOKED owner, which would hide the real state", () => {
    const findings = run([
      owner("secours@bde-insa-hdf.com"),
      owner("parti@gmail.com", { status: VAULT_STATUS.REVOKED }),
    ]);
    expect(kinds(findings)).toContain("SINGLE_OWNER");
  });

  it("raises SINGLE_OWNER for a coffre with no members at all", () => {
    const findings = run([], { emptyOrgs: ["Caribou Game Club"] });
    expect(kinds(findings)).toContain("SINGLE_OWNER");
  });

  it("raises NO_BREAK_GLASS when the BDE account is not an owner", () => {
    const findings = run([owner("president@gmail.com"), owner("tresorier@gmail.com")], {
      breakGlassEmail: "secours@bde-insa-hdf.com",
    });
    expect(kinds(findings)).toContain("NO_BREAK_GLASS");
    expect(kinds(findings)).not.toContain("SINGLE_OWNER");
  });

  it("is quiet when the break-glass account is one of the owners", () => {
    const findings = run([owner("SECOURS@bde-insa-hdf.com"), owner("president@gmail.com")], {
      breakGlassEmail: "secours@bde-insa-hdf.com",
    });
    expect(kinds(findings)).not.toContain("NO_BREAK_GLASS");
  });
});

describe("vault reconciliation, roster drift", () => {
  const twoOwners = [owner("secours@bde-insa-hdf.com"), owner("president@gmail.com")];

  it("reports a coffre member who is on no current roster", () => {
    const findings = run([...twoOwners, member({ email: "ancien@gmail.com" })], {
      roster: [person({ emails: ["president@gmail.com"] })],
      breakGlassEmail: "secours@bde-insa-hdf.com",
    });
    const stale = findings.filter((f) => f.kind === "STALE_MEMBER");
    expect(stale.map((f) => f.email)).toEqual(["ancien@gmail.com"]);
  });

  it("matches a person on ANY of their known addresses", () => {
    const findings = run([...twoOwners, member({ email: "lea.perso@gmail.com" })], {
      roster: [
        person({ emails: ["president@gmail.com"] }),
        person({ studentId: "stu-2", emails: ["lea@insa-hdf.fr", "lea.perso@gmail.com"] }),
      ],
      breakGlassEmail: "secours@bde-insa-hdf.com",
    });
    expect(kinds(findings)).not.toContain("STALE_MEMBER");
  });

  it("never reports the break-glass account as stale", () => {
    const findings = run(twoOwners, {
      roster: [person({ emails: ["president@gmail.com"] })],
      breakGlassEmail: "secours@bde-insa-hdf.com",
    });
    expect(kinds(findings)).not.toContain("STALE_MEMBER");
  });

  it("reports an officer with no coffre membership", () => {
    const findings = run(twoOwners, {
      roster: [
        person({ emails: ["president@gmail.com"] }),
        person({
          studentId: "stu-2",
          name: "Paul Dubois",
          emails: ["tresorier@gmail.com"],
          roleInOrg: "Trésorier",
          isOfficer: true,
        }),
      ],
      breakGlassEmail: "secours@bde-insa-hdf.com",
    });
    const missing = findings.filter((f) => f.kind === "MISSING_ACCOUNT");
    expect(missing).toHaveLength(1);
    expect(missing[0]?.personName).toBe("Paul Dubois");
  });

  it("does not chase a plain member who has no coffre account", () => {
    const findings = run(twoOwners, {
      roster: [person({ emails: ["quelquun@gmail.com"], isOfficer: false })],
      breakGlassEmail: "secours@bde-insa-hdf.com",
    });
    expect(kinds(findings)).not.toContain("MISSING_ACCOUNT");
  });
});

describe("vault reconciliation, hygiene", () => {
  const twoOwners = [owner("secours@bde-insa-hdf.com"), owner("president@gmail.com")];
  // The president is on the roster, so the only findings each case produces are
  // the ones it is actually about.
  const opts = {
    breakGlassEmail: "secours@bde-insa-hdf.com",
    roster: [person({ emails: ["president@gmail.com"] })],
  };

  it("reports an invitation left unaccepted past the window", () => {
    const findings = run(
      [
        ...twoOwners,
        member({
          email: "jamais@gmail.com",
          status: VAULT_STATUS.INVITED,
          createdAt: "2026-06-01T00:00:00Z",
        }),
      ],
      opts,
    );
    expect(kinds(findings)).toContain("PENDING_INVITE");
  });

  it("leaves a fresh invitation alone, and calls it neither stale nor inactive", () => {
    const findings = run(
      [
        ...twoOwners,
        member({
          email: "hier@gmail.com",
          status: VAULT_STATUS.INVITED,
          createdAt: "2026-09-16T00:00:00Z",
          lastActive: null,
        }),
      ],
      opts,
    );
    expect(kinds(findings)).not.toContain("PENDING_INVITE");
    expect(kinds(findings)).not.toContain("STALE_MEMBER");
    expect(kinds(findings)).not.toContain("INACTIVE_ACCOUNT");
  });

  it("reports an account that has never been used", () => {
    const findings = run([...twoOwners, member({ email: "jamais@gmail.com", lastActive: null })], {
      ...opts,
      roster: [
        person({ emails: ["president@gmail.com"] }),
        person({ emails: ["jamais@gmail.com"] }),
      ],
    });
    expect(kinds(findings)).toContain("INACTIVE_ACCOUNT");
  });

  it("reports a coffre whose name matches no organization, and still checks its owners", () => {
    const findings = run([owner("president@gmail.com", { orgName: "Club Inconnu" })], {
      orgs: [ORG],
    });
    expect(kinds(findings)).toContain("UNMATCHED_ORG");
    expect(kinds(findings)).toContain("SINGLE_OWNER");
    expect(findings.every((f) => f.orgId === null)).toBe(true);
  });

  it("matches an organization whose name differs only by case and accents", () => {
    const findings = run(
      [
        owner("a@x.fr", { orgName: "caribou  game  CLUB" }),
        owner("b@x.fr", { orgName: "caribou  game  CLUB" }),
      ],
      {
        orgs: [ORG],
      },
    );
    expect(kinds(findings)).not.toContain("UNMATCHED_ORG");
  });

  it("tallies every kind for the run row", () => {
    const summary = summarize(run([owner("president@gmail.com")]));
    expect(summary.SINGLE_OWNER).toBe(1);
    expect(summary.STALE_MEMBER).toBe(1);
    expect(summary.MISSING_ACCOUNT).toBe(0);
  });
});
