import "@/lib/load-env";
import cron, { type ScheduledTask } from "node-cron";
import { db, pgLocks } from "@/db";
import { env } from "@/lib/env";
import { stopOutreach } from "@/lib/outreach";
import { closeBrowser } from "@/lib/outreach/form";
import { JOBS, effectiveSchedule, scheduleEnvKey } from "@/lib/pipeline/registry";
import { runJob, type JobTrigger, type RunJobOutcome } from "@/lib/pipeline/run-job";
import { getSetting, type Settings } from "@/lib/settings";
import { notify } from "@/providers/hnotis";
import { JOB_NAMES, type JobName } from "@/lib/types";

/**
 * Ledo worker: runs every job in JOBS on its cron schedule.
 *
 *   npm run worker                    schedule all jobs
 *   npm run worker -- --once scrape   run one job now and exit
 *
 * Env:
 *   WORKER_JOBS=scrape,build          only schedule these jobs
 *   CRON_<JOB>_SCHEDULE="*\/5 * * * *"  default schedule (e.g. CRON_BUILD_POLL_SCHEDULE);
 *                                    Settings → Schedules wins and is reloaded every minute
 *   TZ=Europe/London                  timezone for schedules (and the send window)
 *   WORKER_SHUTDOWN_TIMEOUT_MS=120000 how long to wait for running jobs on shutdown
 *   WORKER_JOB_MAX_MINUTES=30         a run longer than this is stuck: alert and exit, systemd restarts the worker
 */

const USAGE = `Usage: npm run worker [-- --once <job>]

  (no flags)     Schedule jobs with node-cron and run until SIGINT/SIGTERM.
  --once <job>   Run a single job immediately and exit. Jobs: ${JOB_NAMES.join(", ")}
  --help         Show this help.

Env: WORKER_JOBS, CRON_<JOB>_SCHEDULE, TZ, WORKER_SHUTDOWN_TIMEOUT_MS`;

const inFlight = new Set<Promise<unknown>>();
/** Scheduled task and the cron expression it was created with, per job. */
const tasks = new Map<JobName, { task: ScheduledTask; expression: string }>();
let reloadTimer: NodeJS.Timeout | undefined;
const RELOAD_MS = 60_000;
let shuttingDown = false;

/** When each running job started, for the watchdog. */
const started = new Map<JobName, number>();
// ponytail: one limit for every job; give slow jobs their own if one legitimately runs longer.
const JOB_MAX_MS = (Number(process.env.WORKER_JOB_MAX_MINUTES) || 30) * 60_000;
/** Failed runs in a row per job; an alert goes out at ALERT_AFTER and again when it recovers. */
const errorStreak = new Map<JobName, number>();
const ALERT_AFTER = 3;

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

async function savedSchedules(): Promise<Settings["schedules"]> {
  try {
    return await getSetting("schedules");
  } catch (err) {
    log(`could not read schedules from settings, using defaults: ${describeError(err)}`);
    return {};
  }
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
  const startedAt = Date.now();
  started.set(job, startedAt);
  const promise = runJob(job, trigger)
    .then((outcome) => {
      log(formatOutcome(job, outcome, Date.now() - startedAt));
      return outcome;
    })
    .catch((err: unknown) => {
      log(`[${job}] crashed: ${describeError(err)}`);
      return null;
    });
  inFlight.add(promise);
  try {
    const outcome = await promise;
    trackErrors(job, outcome);
    return outcome;
  } finally {
    inFlight.delete(promise);
    started.delete(job);
  }
}

function trackErrors(job: JobName, outcome: RunJobOutcome | null) {
  const before = errorStreak.get(job) ?? 0;
  const now = outcome && outcome.status !== "error" ? 0 : before + 1;
  errorStreak.set(job, now);
  const last = outcome?.message?.split("\n")[0] ?? "crashed";
  if (now === ALERT_AFTER) void notify(`Ledo: ${job} is failing`, `${now} runs in a row failed. Last: ${last}`.slice(0, 300));
  if (now === 0 && before >= ALERT_AFTER) void notify(`Ledo: ${job} recovered`, `Working again after ${before} failed runs.`);
}

/**
 * A stuck job (hung connection, a page that never settles) blocks every later run of itself without crashing, so
 * systemd never notices. Exit instead: systemd restarts the worker, the dead connections free the job locks, and
 * leads locked by the stuck run expire after LOCK_TTL.
 */
function startWatchdog() {
  setInterval(async () => {
    for (const [job, at] of started) {
      const minutes = Math.round((Date.now() - at) / 60_000);
      if (Date.now() - at < JOB_MAX_MS || shuttingDown) continue;
      log(`[${job}] stuck for ${minutes} min, exiting so systemd restarts the worker`);
      await notify("Ledo worker restarted itself", `${job} was stuck for ${minutes} min.`);
      process.exit(1);
    }
  }, 60_000).unref();
}

function printSchedule(jobs: JobName[], timezone: string) {
  const rows = jobs.map((job) => {
    const entry = tasks.get(job);
    const next = entry?.task.getNextRun();
    return [job, entry?.expression ?? "-", next ? next.toISOString() : "-", JOBS[job].description];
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
  await Promise.all([db.$client.end({ timeout: 5 }), pgLocks.end({ timeout: 5 })]);
}

async function shutdown(signal: string) {
  if (shuttingDown) {
    log(`${signal} again, exiting immediately`);
    process.exit(1);
  }
  shuttingDown = true;
  log(`${signal} received, stopping schedules`);
  clearInterval(reloadTimer);
  await Promise.all([...tasks.values()].map((t) => t.task.stop()));
  // Outreach waits minutes between sends; make it stop after the lead in hand so the run finishes before we exit.
  stopOutreach();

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

function schedule(job: JobName, expression: string) {
  const task = cron.schedule(
    expression,
    async () => {
      if (!shuttingDown) await execute(job, "cron");
    },
    { name: job, noOverlap: true, timezone: process.env.TZ || undefined },
  );
  task.on("execution:overlap", () => log(`[${job}] skipped: previous run still in progress`));
  tasks.set(job, { task, expression });
}

/** Pick up schedule changes made in Settings without restarting the worker. */
async function reloadSchedules(jobs: JobName[]) {
  const saved = await savedSchedules();
  for (const job of jobs) {
    const expression = effectiveSchedule(job, saved);
    const current = tasks.get(job);
    if (current?.expression === expression || shuttingDown) continue;
    if (!cron.validate(expression)) {
      log(`[${job}] ignoring invalid schedule "${expression}"`);
      continue;
    }
    await current?.task.stop();
    schedule(job, expression);
    log(`[${job}] schedule changed to "${expression}"`);
  }
}

async function startScheduler() {
  const jobs = selectedJobs();
  const timezone = process.env.TZ || Intl.DateTimeFormat().resolvedOptions().timeZone;
  const saved = await savedSchedules();

  for (const job of jobs) {
    const expression = effectiveSchedule(job, saved);
    if (!cron.validate(expression)) {
      throw new Error(`Invalid cron expression for ${job} ("${expression}"); check Settings → Schedules or ${scheduleEnvKey(job)}`);
    }
    schedule(job, expression);
  }

  printSchedule(jobs, timezone);
  startWatchdog();
  reloadTimer = setInterval(() => void reloadSchedules(jobs), RELOAD_MS);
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
  startScheduler().catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}

process.on("unhandledRejection", (err) => log(`unhandled rejection: ${err instanceof Error ? err.stack : String(err)}`));
// State after an uncaught exception can't be trusted: alert, exit, let systemd start a clean worker.
process.on("uncaughtException", (err) => {
  log(`uncaught exception: ${err.stack ?? err.message}`);
  void notify("Ledo worker crashed", err.message.slice(0, 300)).finally(() => process.exit(1));
});

try {
  main();
} catch (err) {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
}
