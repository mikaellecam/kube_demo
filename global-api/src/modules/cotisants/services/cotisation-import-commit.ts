/**
 * The policy half of the commit, kept pure so it can be tested without a
 * database, a treasury or a resolver.
 *
 * What lives here is every decision that does not need to talk to anything: may
 * this row become a cotisation at all, what instant does its date mean, and how
 * should a failure be classified. `CotisationImportService.commitRow` is then
 * just the wiring.
 */

/** Enough of an import row to decide whether it can be committed. */
export interface CommittableRow<M extends string = string> {
  paidOn: string | null;
  paymentMethod: M | null;
}

/**
 * Success carries the validated values rather than a bare flag, so the caller
 * gets them already narrowed to non-null and never needs a `!` to use them.
 */
export type RowCheck<M extends string = string> =
  | { ok: true; paidOn: string; paymentMethod: M }
  | { ok: false; error: string };

/**
 * Whether this row can be recorded.
 *
 * Both refusals are about money that would go missing rather than about tidiness:
 *
 *  - No date. `claimBatch` groups by (payment date, method), so a row without one
 *    has no batch to join. Defaulting to today would silently post a week of
 *    rentrée takings to whatever day the import happened to be run.
 *  - No payment method. `claimBatch` returns null without one, so the cotisation
 *    is recorded but never rolled into a compta détaillée line. The student
 *    counts as a cotisant and the treasury never sees the money, which is the
 *    worst of both outcomes because nothing looks wrong from either side.
 *
 * Failing the row keeps it visible in the outcome report next to its source line
 * number, which is what the reviewer reconciles against the spreadsheet.
 */
export function validateRowForCommit<M extends string>(row: CommittableRow<M>): RowCheck<M> {
  if (!row.paidOn) {
    return {
      ok: false,
      error: "Aucune date de paiement, la cotisation ne peut pas être rattachée à la compta.",
    };
  }
  if (!row.paymentMethod) {
    return {
      ok: false,
      error: "Aucun moyen de paiement, la cotisation ne serait rattachée à aucune ligne compta.",
    };
  }
  return { ok: true, paidOn: row.paidOn, paymentMethod: row.paymentMethod };
}

/**
 * The instant to record for a calendar day.
 *
 * Anchored at noon UTC rather than midnight. `CotisationBatchesService` derives
 * the batch day by formatting this instant in Europe/Paris, and midnight UTC is
 * only one hour from the previous day in winter and two in summer. Noon is far
 * from either boundary, so the day the treasurer sees is the day written on the
 * sheet whatever the offset.
 */
export function paidAtFor(paidOn: string): Date {
  return new Date(`${paidOn}T12:00:00Z`);
}

/** Postgres unique violation: this person already has a cotisation this mandate. */
export function isUniqueViolation(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code?: string }).code === "23505"
  );
}
