/**
 * NFD-normalize, strip combining marks (accents), collapse whitespace,
 * lowercase. The canonical comparable form of a person's first/last name.
 *
 * Lives in `common/` because several modules need it: `students` stores the
 * result on `students.normalized_full_name` so DB queries don't need the
 * `unaccent` Postgres extension, and the spreadsheet imports match names with it.
 * It is a pure function, not a service, so importing it across modules does not
 * breach the "modules export only services" rule.
 */
export function normalizeName(s: string): string {
  return s.normalize("NFD").replace(/\p{M}/gu, "").replace(/\s+/g, " ").trim().toLowerCase();
}

export function normalizedFullName(firstName: string, lastName: string): string {
  return `${normalizeName(firstName)}|${normalizeName(lastName)}`;
}
