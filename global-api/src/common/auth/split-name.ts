/**
 * Authentik stores one `name` field, so any first/last split is a guess. This
 * is the single place that guess is made: the mobile auto-claim (session guard)
 * and the dashboard first-login form must agree, or the same person gets two
 * differently-named rows.
 *
 * The rule is "first token is the prénom, everything after it is the nom".
 *
 * It used to be the reverse (last token is the nom). Measured against the 496
 * real Authentik accounts, the 38 names with three or more tokens are almost
 * entirely French and Iberian surnames that carry a particle or are compound —
 * `Mikael Le Cam`, `Ismael de la Rosa Pérez`, `Camille Prieur Delpeyroux`,
 * `Augustin De Degezelle`, `Tânia Cyngiser Lopes Conde`. Last-token got all of
 * those wrong. It only wins on a two-word given name (`Danh Minh Nguyen`), of
 * which there were two.
 *
 * It also matches how the name is built: the Authentik enrollment prompt asks
 * for prénom and nom separately and joins them with a space, so the nom is by
 * construction the tail.
 */
export function splitName(fullName: string): { firstName: string; lastName: string } {
  const parts = fullName.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return { firstName: "", lastName: "" };
  if (parts.length === 1) return { firstName: parts[0], lastName: "" };
  return { firstName: parts[0], lastName: parts.slice(1).join(" ") };
}
