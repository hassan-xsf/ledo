import "dotenv/config";
import cron, { type ScheduledTask } from "node-cron";
import { db } from "@/db";
import { env } from "@/lib/env";
import { closeBrowser } from "@/lib/outreach/form";
import { JOBS } from "@/lib/pipeline/registry";
import { runJob, type JobTrigger, type RunJobOutcome } from "@/lib/pipeline/run-job";
import { JOB_NAMES, type JobName } from "@/lib/types";

/**
 * Ledo worker: runs every job in JOBS on its cron schedule.
 *
 *   npm run worker                    schedule all jobs
 *   npm run worker -- --once scrape   run one job now and exit
 *
 * Env:
 *   WORKER_JOBS=scrape,build          only schedule these jobs
 *   CRON_<JOB>_SCHEDULE="*\/5 * * * *"  override a schedule (e.g. CRON_BUILD_POLL_SCHEDULE)
 *   TZ=Europe/London                  timezone for schedules (and the send window)
 *   WORKER_SHUTDOWN_TIMEOUT_MS=120000 how long to wait for running jobs on shutdown
 */

const USAGE = `Usage: npm run worker [-- --once <job>]

  (no flags)     Schedule jobs with node-cron and run until SIGINT/SIGTERM.
  --once <job>   Run a single job immediately and exit. Jobs: ${JOB_NAMES.join(", ")}
  --help         Show this help.

Env: WORKER_JOBS, CRON_<JOB>_SCHEDULE, TZ, WORKER_SHUTDOWN_TIMEOUT_MS`;

const inFlight = new Set<Promise<unknown>>();
const tasks: ScheduledTask[] = [];
let shuttingDown = false;

function log(message: string) {
  console.log(`${new Date().toISOString()} ${message}`);
}

/** Error message plus its cause (drizzle wraps driver errors as "Failed query: ..."). */
function describeError(err: unknown): string {
  if (!(err instanceof Error)) return String(err);
  const cause = err.cause instanceof Error ? ` (cause: ${err.cause.message})` : "";
  return `${err.message.split("\n")[0]}${cause}`;
}

function isJobName(value: string): value is JobName {
  return (JOB_NAMES as readonly string[]).includes(value);
}

/** "build-poll" -> "CRON_BUILD_POLL_SCHEDULE" */
function scheduleEnvKey(job: JobName): string {
  return `CRON_${job.toUpperCase().replace(/-/g, "_")}_SCHEDULE`;
}

function scheduleFor(job: JobName): string {
  return process.env[scheduleEnvKey(job)]?.trim() || JOBS[job].schedule;
}

/** Jobs this worker runs: WORKER_JOBS if set, otherwise all of them. */
function selectedJobs(): JobName[] {
  const raw = process.env.WORKER_JOBS?.trim();
  if (!raw) return [...JOB_NAMES];
  const names = raw.split(",").map((s) => s.trim()).filter(Boolean);
  const unknown = names.filter((n) => !isJobName(n));
  if (unknown.length) throw new Error(`WORKER_JOBS has unknown job(s): ${unknown.join(", ")}`);
  return JOB_NAMES.filter((n) => names.includes(n));
}

function formatOutcome(job: JobName, outcome: RunJobOutcome, ms: number): string {
  const run = outcome.runId ? ` run=#${outcome.runId}` : "";
  const counts = `processed=${outcome.processed} ok=${outcome.succeeded} failed=${outcome.failed}`;
  const message = outcome.message ? ` | ${outcome.message.split("\n")[0]}` : "";
  return `[${job}] ${outcome.status}${run} ${counts} ${(ms / 1000).toFixed(1)}s${message}`;
}

/** Run a job, log one line with its outcome, and track it for graceful shutdown. */
async function execute(job: JobName, trigger: JobTrigger): Promise<RunJobOutcome | null> {
  const started = Date.now();
  const promise = runJob(job, trigger)
    .then((outcome) => {
      log(formatOutcome(job, outcome, Date.now() - started));
      return outcome;
    })
    .catch((err: unknown) => {
      log(`[${job}] crashed: ${describeError(err)}`);
      return null;
    });
  inFlight.add(promise);
  try {
    return await promise;
  } finally {
    inFlight.delete(promise);
  }
}

function printSchedule(jobs: JobName[], timezone: string) {
  const rows = jobs.map((job) => {
    const task = tasks.find((t) => t.name === job);
    const next = task?.getNextRun();
    return [job, scheduleFor(job), next ? next.toISOString() : "-", JOBS[job].description];
  });
  const header = ["JOB", "SCHEDULE", "NEXT RUN (UTC)", "DESCRIPTION"];
  const widths = header.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i].length)));
  const line = (cells: string[]) => cells.map((c, i) => c.padEnd(widths[i])).join("  ").trimEnd();
  console.log(`\nLedo worker - timezone ${timezone}, outreach dry run: ${env.OUTREACH_DRY_RUN}`);
  console.log(line(header));
  for (const r of rows) console.log(line(r));
  console.log("");
}

async function closeResources() {
  try {
    await closeBrowser();
  } catch (err) {
    log(`closeBrowser failed: ${describeError(err)}`);
  }
  await db.$client.end({ timeout: 5 });
}

async function shutdown(signal: string) {
  if (shuttingDown) {
    log(`${signal} again, exiting immediately`);
    process.exit(1);
  }
  shuttingDown = true;
  log(`${signal} received, stopping schedules`);
  await Promise.all(tasks.map((t) => t.stop()));

  if (inFlight.size) {
    const timeoutMs = Number(process.env.WORKER_SHUTDOWN_TIMEOUT_MS) || 120_000;
    log(`waiting for ${inFlight.size} running job(s) (up to ${timeoutMs / 1000}s)`);
    const timeout = new Promise((resolve) => setTimeout(resolve, timeoutMs).unref());
    await Promise.race([Promise.allSettled([...inFlight]), timeout]);
  }

  await closeResources();
  log("worker stopped");
  process.exit(0);
}

async function runOnce(job: string) {
  if (!isJobName(job)) {
    console.error(`Unknown job "${job}". Jobs: ${JOB_NAMES.join(", ")}`);
    process.exit(2);
  }
  const outcome = await execute(job, "manual");
  await closeResources();
  process.exit(outcome && outcome.status !== "error" ? 0 : 1);
}

function startScheduler() {
  const jobs = selectedJobs();
  const timezone = process.env.TZ || Intl.DateTimeFormat().resolvedOptions().timeZone;

  for (const job of jobs) {
    const expression = scheduleFor(job);
    if (!cron.validate(expression)) {
      throw new Error(`Invalid cron expression for ${job} ("${expression}"); check ${scheduleEnvKey(job)}`);
    }
    const task = cron.schedule(
      expression,
      async () => {
        if (!shuttingDown) await execute(job, "cron");
      },
      { name: job, noOverlap: true, timezone: process.env.TZ || undefined },
    );
    task.on("execution:overlap", () => log(`[${job}] skipped: previous run still in progress`));
    tasks.push(task);
  }

  printSchedule(jobs, timezone);
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
}

function main() {
  const args = process.argv.slice(2);
  if (args.includes("--help") || args.includes("-h")) {
    console.log(USAGE);
    return;
  }
  const onceIndex = args.indexOf("--once");
  if (onceIndex >= 0) {
    void runOnce(args[onceIndex + 1] ?? "");
    return;
  }
  startScheduler();
}

process.on("unhandledRejection", (err) => log(`unhandled rejection: ${err instanceof Error ? err.stack : String(err)}`));

try {
  main();
} catch (err) {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
}
