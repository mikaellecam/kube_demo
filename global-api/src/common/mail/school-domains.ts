import { envList } from "@common/config/env";

/**
 * The email domains that count as proof of INSA membership.
 *
 * `@insa-hdf.fr` is an ALIAS onto the same UPHF Zimbra mailbox as the student's
 * `@uphf.fr` address, and that is precisely why it is the one we accept: the
 * alias is issued only to students of the engineering school. Everyone at INSA
 * holds both addresses; the rest of the university holds only `@uphf.fr`.
 *
 * ⚠ DO NOT ADD `uphf.fr` HERE. It looks like a harmless convenience — students
 * know that form of their address, and it reaches the same inbox — but the two
 * domains do NOT identify the same population. Accepting `@uphf.fr` would let
 * any UPHF student, from any faculty, prove "INSA membership" they do not have,
 * which is the single thing this whole verification flow exists to establish.
 * The convenience belongs in the copy (every screen teaches the swap), not here.
 *
 * The list is deliberately NOT used to rewrite an address into a canonical
 * domain. A rewrite would store an address nobody ever proved — the mail is
 * delivered to what the student typed, so that is what gets recorded.
 */
const DEFAULT_DOMAINS = ["insa-hdf.fr"];

/** Lowercased domain list, from `SCHOOL_EMAIL_DOMAINS` or the default. */
export function schoolEmailDomains(): string[] {
  return envList("SCHOOL_EMAIL_DOMAINS", DEFAULT_DOMAINS).map((d) =>
    d.trim().toLowerCase().replace(/^@/, ""),
  );
}

/**
 * True when `email` sits on a school domain.
 *
 * Exact domain match, never a suffix test: `endsWith("insa-hdf.fr")` would also
 * accept `evil-insa-hdf.fr`, which is a domain an attacker can register.
 */
export function isSchoolEmail(email: string | null | undefined): boolean {
  if (!email) return false;
  const at = email.lastIndexOf("@");
  if (at <= 0 || at === email.length - 1) return false;
  const domain = email
    .slice(at + 1)
    .trim()
    .toLowerCase();
  return schoolEmailDomains().includes(domain);
}
