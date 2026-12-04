import { NestFactory } from "@nestjs/core";
import { Logger } from "@nestjs/common";
import { writeFileSync } from "node:fs";
import { AppModule } from "../app.module";
import { envOptional } from "@common/config/env";
import { VaultReconService } from "@modules/vault/services/vault-recon.service";

/**
 * The nightly coffres reconciliation.
 *
 * A standalone script on a host timer, the same shape as charter-reminders and
 * the six backup timers, and for the same three reasons: it cannot double-run
 * across replicas, systemd records its exit status, and it can be run by hand
 * during an incident without a deploy.
 *
 * It runs AFTER the backup job, because the backup is what produces both the
 * consistent SQLite snapshot and the metadata export this reads. Ordering is by
 * clock rather than by a systemd dependency: the two live on the same host but
 * in different units, and a hard `After=` would make a skipped backup silently
 * skip the report instead of leaving a stale-metric trail.
 *
 * Idempotent on the export's own timestamp, so running it twice against the same
 * night's file writes nothing the second time.
 *
 * Exit codes: 0 on a clean pass or a skip, 1 if the reconciliation threw. An
 * unconfigured VAULT_EXPORT_PATH is a failure here, not a silent success: the
 * only thing worse than no report is a report that says nothing is wrong.
 */
async function main(): Promise<number> {
  const logger = new Logger("vault-reconcile");
  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: ["error", "warn", "log"],
  });
  try {
    const result = await app.get(VaultReconService).reconcile();
    if (result.skipped) {
      logger.log(`export du ${result.snapshotAt?.toISOString()} déjà rapproché, rien à faire`);
      // Deliberately NO metrics here. A skip carries no counts (it did not
      // recompute anything), so writing them would publish zeros over the real
      // figures and turn "3 coffres are one departure from unrecoverable" into
      // "all clear" until the next real run. Leaving the previous file in place
      // keeps the last true values AND stops the success timestamp advancing,
      // so an export that stays stuck for days surfaces as staleness instead of
      // as silence. Same reasoning as _previous_success in ops/backup/bin/lib.sh.
      return 0;
    }
    if (result.criticalCount > 0) {
      // The only line that matters at 03:00. A coffre below two confirmed owners
      // is one graduation from being unrecoverable, and nothing else in the
      // estate would notice.
      logger.warn(
        `${result.criticalCount} coffre(s) sans second propriétaire ou sans compte de secours`,
      );
    }
    writeMetrics(result.criticalCount, result.findingCount, result.orgCount);
    return 0;
  } catch (err) {
    logger.error(`rapprochement échoué : ${(err as Error).message}`);
    writeMetrics(0, 0, 0, 1);
    return 1;
  } finally {
    await app.close();
  }
}

/**
 * node-exporter textfile metrics, matching the backup and charter timers.
 *
 * `vault_recon_critical_total` is the one worth alerting on, and
 * `vault_recon_last_success_timestamp_seconds` is what turns "the job quietly
 * stopped" into a page rather than into a coffre nobody noticed was orphaned.
 */
function writeMetrics(critical: number, findings: number, orgs: number, error = 0): void {
  const dir = envOptional("METRICS_TEXTFILE_DIR");
  if (!dir) return;
  const now = Math.floor(Date.now() / 1000);
  const lines = [
    "# HELP vault_recon_critical_total Coffres with fewer than two owners or no break-glass account.",
    "# TYPE vault_recon_critical_total gauge",
    `vault_recon_critical_total ${critical}`,
    "# HELP vault_recon_findings_total All reconciliation findings in the last run.",
    "# TYPE vault_recon_findings_total gauge",
    `vault_recon_findings_total ${findings}`,
    "# HELP vault_recon_orgs_total Coffres seen in the last export.",
    "# TYPE vault_recon_orgs_total gauge",
    `vault_recon_orgs_total ${orgs}`,
    "# HELP vault_recon_last_error Whether the last run failed outright.",
    "# TYPE vault_recon_last_error gauge",
    `vault_recon_last_error ${error}`,
  ];
  if (!error) {
    lines.push(
      "# HELP vault_recon_last_success_timestamp_seconds Unix time of the last clean run.",
      "# TYPE vault_recon_last_success_timestamp_seconds gauge",
      `vault_recon_last_success_timestamp_seconds ${now}`,
    );
  }
  try {
    writeFileSync(`${dir.replace(/\/$/, "")}/vault_recon.prom`, lines.join("\n") + "\n");
  } catch {
    // A missing or read-only metrics directory must never fail the run.
  }
}

main()
  .then((code) => process.exit(code))
  .catch((err) => {
    console.error("vault-reconcile crashed:", err);
    process.exit(1);
  });
