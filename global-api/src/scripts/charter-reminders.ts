import { NestFactory } from "@nestjs/core";
import { Logger } from "@nestjs/common";
import { AppModule } from "../app.module";
import { AcCharterRemindersService } from "@modules/documents/services/ac-charter-reminders.service";
import { AcMandatesService } from "@modules/organizations/services/ac-mandates.service";
import { writeFileSync } from "node:fs";
import { envOptional } from "@common/config/env";

/**
 * The daily charter reminder sweep.
 *
 * A standalone script driven by a host systemd timer, not an in-process cron,
 * and that is the repo's existing house style for anything on a clock: there are
 * already six timers under ops/backup/systemd and no scheduler anywhere in the
 * API. Three things follow from it that an @nestjs/schedule decorator would not
 * give us. It cannot double-send if the API ever runs more than one replica. It
 * cannot be silently dead, because systemd records the exit status and the
 * textfile metric below goes stale in Grafana. And it can be run by hand during
 * an incident without redeploying anything.
 *
 * Idempotency is a database constraint rather than a lock: the partial unique on
 * (org_id, kind, deadline_on) makes a second run for the same deadline a no-op,
 * so a retry, an overlapping run or a manual invocation are all harmless.
 *
 * Exit codes: 0 on a clean pass, 1 if the sweep threw. Individual mail failures
 * are recorded per association and do NOT fail the run, because one dead contact
 * address must not stop the other twenty being chased.
 */
async function main(): Promise<number> {
  const logger = new Logger("charter-reminders");
  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: ["error", "warn", "log"],
  });
  try {
    // Plans that have matured become facts BEFORE the reminders are computed, so
    // a handover landing today is reflected in the same run rather than the next
    // one. This is the only place a future passation date is turned into the
    // charter's re-signature trigger.
    const { settled } = await app.get(AcMandatesService).settleDuePassations();
    if (settled > 0) logger.log(`${settled} passation(s) arrived and were recorded`);

    const reminders = app.get(AcCharterRemindersService);
    const result = await reminders.sweep();
    if (result.unreachable.length > 0) {
      // Not a failure, but the only symptom of an association whose contact
      // address is a former president's mailbox, so it must be visible.
      logger.warn(`no contact address for: ${result.unreachable.join(", ")}`);
    }
    writeMetrics(result.sent, result.failed, result.unreachable.length);
    return 0;
  } catch (err) {
    logger.error(`sweep failed: ${(err as Error).message}`);
    writeMetrics(0, 0, 0, 1);
    return 1;
  } finally {
    await app.close();
  }
}

/**
 * A node-exporter textfile metric, matching how the backup timers report.
 *
 * `charter_reminders_last_success_timestamp_seconds` is the one that matters: a
 * staleness alert on it is what turns "the sweep quietly stopped running" into a
 * page, instead of into an association discovering in November that nobody ever
 * warned it.
 */
function writeMetrics(sent: number, failed: number, unreachable: number, error = 0): void {
  const dir = envOptional("METRICS_TEXTFILE_DIR");
  if (!dir) return;
  const now = Math.floor(Date.now() / 1000);
  const lines = [
    "# HELP charter_reminders_sent_total Charter reminder emails sent in the last run.",
    "# TYPE charter_reminders_sent_total gauge",
    `charter_reminders_sent_total ${sent}`,
    "# HELP charter_reminders_failed_total Reminders whose delivery threw in the last run.",
    "# TYPE charter_reminders_failed_total gauge",
    `charter_reminders_failed_total ${failed}`,
    "# HELP charter_reminders_unreachable_total Associations due a reminder with no contact address.",
    "# TYPE charter_reminders_unreachable_total gauge",
    `charter_reminders_unreachable_total ${unreachable}`,
    "# HELP charter_reminders_last_error Whether the last run failed outright.",
    "# TYPE charter_reminders_last_error gauge",
    `charter_reminders_last_error ${error}`,
  ];
  if (!error) {
    lines.push(
      "# HELP charter_reminders_last_success_timestamp_seconds Unix time of the last clean run.",
      "# TYPE charter_reminders_last_success_timestamp_seconds gauge",
      `charter_reminders_last_success_timestamp_seconds ${now}`,
    );
  }
  const target = `${dir.replace(/\/$/, "")}/charter_reminders.prom`;
  try {
    // Written whole then moved into place would be better still; node-exporter
    // tolerates a partial read by skipping the file for that scrape.
    writeFileSync(target, lines.join("\n") + "\n");
  } catch {
    // A metrics directory that is missing or read-only must never fail the sweep.
  }
}

main()
  .then((code) => process.exit(code))
  .catch((err) => {
    console.error("charter-reminders crashed:", err);
    process.exit(1);
  });
