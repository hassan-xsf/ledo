import { and, desc, eq, gte, sql, type SQL } from "drizzle-orm";
import { db } from "@/db";
import { jobRuns, type JobRun } from "@/db/schema";
import { DEMO_JOBS, JOBS, effectiveSchedule } from "@/lib/pipeline/registry";
import { getSetting } from "@/lib/settings";
import { JOB_NAMES, JOB_STATUSES, type JobName, type JobStatus } from "@/lib/types";
import { describeCron, nextCronRun } from "./cron";

export interface JobHealth {
  name: JobName;
  label: string;
  description: string;
  schedule: string;
  scheduleText: string;
  nextRunAt: Date | null;
  enabled: boolean;
  lastRun: JobRun | null;
  lastSuccessAt: Date | null;
  runs24h: number;
  errors24h: number;
  processed24h: number;
  succeeded24h: number;
  failed24h: number;
}

export async function getJobHealth(): Promise<JobHealth[]> {
  const [latest, stats, lastOk, enabled, schedules] = await Promise.all([
    db.selectDistinctOn([jobRuns.job]).from(jobRuns).orderBy(jobRuns.job, desc(jobRuns.startedAt)),
    db
      .select({
        job: jobRuns.job,
        runs: sql<number>`count(*)::int`.mapWith(Number),
        errors: sql<number>`(count(*) filter (where ${jobRuns.status} = 'error'))::int`.mapWith(Number),
        processed: sql<number>`coalesce(sum(${jobRuns.processed}), 0)::int`.mapWith(Number),
        succeeded: sql<number>`coalesce(sum(${jobRuns.succeeded}), 0)::int`.mapWith(Number),
        failed: sql<number>`coalesce(sum(${jobRuns.failed}), 0)::int`.mapWith(Number),
      })
      .from(jobRuns)
      .where(gte(jobRuns.startedAt, sql`now() - interval '24 hours'`))
      .groupBy(jobRuns.job),
    db
      .select({ job: jobRuns.job, at: sql<Date | null>`max(${jobRuns.finishedAt})`.mapWith((v) => (v ? new Date(v) : null)) })
      .from(jobRuns)
      .where(eq(jobRuns.status, "success"))
      .groupBy(jobRuns.job),
    getSetting("jobsEnabled"),
    getSetting("schedules"),
  ]);
  const { mode } = await getSetting("offer");

  const latestBy = new Map(latest.map((r) => [r.job, r]));
  const statsBy = new Map(stats.map((r) => [r.job, r]));
  const okBy = new Map(lastOk.map((r) => [r.job, r.at]));

  return JOB_NAMES.filter((name) => mode === "websites" || !DEMO_JOBS.includes(name)).map((name) => {
    const def = JOBS[name];
    const s = statsBy.get(name);
    const schedule = effectiveSchedule(name, schedules);
    return {
      name,
      label: def.label,
      description: def.description,
      schedule,
      scheduleText: describeCron(schedule),
      nextRunAt: nextCronRun(schedule),
      enabled: enabled[name] !== false,
      lastRun: latestBy.get(name) ?? null,
      lastSuccessAt: okBy.get(name) ?? null,
      runs24h: s?.runs ?? 0,
      errors24h: s?.errors ?? 0,
      processed24h: s?.processed ?? 0,
      succeeded24h: s?.succeeded ?? 0,
      failed24h: s?.failed ?? 0,
    };
  });
}

export const JOB_RUNS_PAGE_SIZE = 50;

export interface JobRunFilters {
  job?: JobName;
  status?: JobStatus;
  /** Include successful runs that found nothing to do (hidden by default; most cron ticks are these). */
  showIdle: boolean;
  page: number;
}

export function parseJobRunFilters(sp: Record<string, string | string[] | undefined>): JobRunFilters {
  const one = (k: string) => (Array.isArray(sp[k]) ? sp[k]?.[0] : sp[k]) as string | undefined;
  const job = one("job");
  const status = one("status");
  return {
    job: (JOB_NAMES as readonly string[]).includes(job ?? "") ? (job as JobName) : undefined,
    status: (JOB_STATUSES as readonly string[]).includes(status ?? "") ? (status as JobStatus) : undefined,
    showIdle: one("idle") === "show",
    page: Math.max(1, Number.parseInt(one("page") ?? "1", 10) || 1),
  };
}

export async function listJobRuns(f: JobRunFilters) {
  const conds: SQL[] = [];
  if (f.job) conds.push(eq(jobRuns.job, f.job));
  if (f.status) conds.push(eq(jobRuns.status, f.status));
  if (!f.showIdle) conds.push(sql`not (${jobRuns.status} = 'success' and ${jobRuns.processed} = 0)`);
  const where = conds.length ? and(...conds) : undefined;

  const [rows, [{ total }]] = await Promise.all([
    db
      .select()
      .from(jobRuns)
      .where(where)
      .orderBy(desc(jobRuns.startedAt), desc(jobRuns.id))
      .limit(JOB_RUNS_PAGE_SIZE)
      .offset((f.page - 1) * JOB_RUNS_PAGE_SIZE),
    db.select({ total: sql<number>`count(*)::int`.mapWith(Number) }).from(jobRuns).where(where),
  ]);
  return { rows, total };
}
