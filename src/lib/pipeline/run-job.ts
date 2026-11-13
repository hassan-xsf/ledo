import { and, eq } from "drizzle-orm";
import { db, pgLocks } from "@/db";
import { jobRuns } from "@/db/schema";
import { getSetting } from "@/lib/settings";
import { JOB_NAMES, type JobName, type JobOptions, type JobStatus } from "@/lib/types";
import { JOBS } from "./registry";

export type JobTrigger = "cron" | "manual" | "api";

export interface RunJobOutcome {
  runId: number | null;
  status: JobStatus | "skipped";
  processed: number;
  succeeded: number;
  failed: number;
  message?: string;
}

/**
 * Run one job and record it in job_runs. A Postgres advisory lock stops the
 * same job from overlapping itself (two cron ticks, or worker + HTTP cron).
 * Never throws: errors are recorded on the run row.
 */
export async function runJob(
  name: JobName,
  trigger: JobTrigger = "cron",
  opts: JobOptions = {},
): Promise<RunJobOutcome> {
  const job = JOBS[name];
  if (!job) throw new Error(`Unknown job "${name}"`);

  const enabled = await getSetting("jobsEnabled");
  if (trigger === "cron" && enabled[name] === false) {
    return { runId: null, status: "skipped", processed: 0, succeeded: 0, failed: 0, message: "Job disabled in settings" };
  }

  // Session-level lock: take and release it on the same reserved connection, not the pool.
  const lockKey = 7_100 + JOB_NAMES.indexOf(name);
  const conn = await pgLocks.reserve();
  const [{ locked }] = await conn<{ locked: boolean }[]>`select pg_try_advisory_lock(${lockKey}) as locked`;
  if (!locked) {
    conn.release();
    return { runId: null, status: "skipped", processed: 0, succeeded: 0, failed: 0, message: "Already running" };
  }

  // We hold the lock, so any other "running" row for this job belongs to a process that died mid-run (restart, crash).
  await db
    .update(jobRuns)
    .set({ status: "error", error: "Interrupted: the process stopped before the run finished", finishedAt: new Date() })
    .where(and(eq(jobRuns.job, name), eq(jobRuns.status, "running")));
  const [run] = await db.insert(jobRuns).values({ job: name, trigger }).returning({ id: jobRuns.id });
  try {
    const result = await job.run(opts);
    const status: JobStatus = result.failed > 0 ? (result.succeeded > 0 ? "partial" : "error") : "success";
    await db
      .update(jobRuns)
      .set({ ...result, status, finishedAt: new Date() })
      .where(eq(jobRuns.id, run.id));
    return { runId: run.id, status, ...result };
  } catch (err) {
    const error = err instanceof Error ? (err.stack ?? err.message) : String(err);
    await db
      .update(jobRuns)
      .set({ status: "error", error, finishedAt: new Date() })
      .where(eq(jobRuns.id, run.id));
    return { runId: run.id, status: "error", processed: 0, succeeded: 0, failed: 0, message: error };
  } finally {
    await conn`select pg_advisory_unlock(${lockKey})`.catch(() => {});
    conn.release();
  }
}
