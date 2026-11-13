import { desc, sql } from "drizzle-orm";
import { db } from "@/db";
import { jobRuns } from "@/db/schema";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/health — public liveness check (the GitHub uptime workflow polls it). Pings the database, checks the
 * worker finished a job lately (503 if not), and reports the latest run of each job (status and counts only).
 */
export async function GET(): Promise<Response> {
  const time = new Date().toISOString();
  try {
    await db.execute(sql`select 1`);
  } catch {
    return Response.json({ ok: false, db: "error", time }, { status: 503 });
  }

  try {
    const runs = await db
      .selectDistinctOn([jobRuns.job], {
        job: jobRuns.job,
        status: jobRuns.status,
        trigger: jobRuns.trigger,
        processed: jobRuns.processed,
        succeeded: jobRuns.succeeded,
        failed: jobRuns.failed,
        startedAt: jobRuns.startedAt,
        finishedAt: jobRuns.finishedAt,
      })
      .from(jobRuns)
      .orderBy(jobRuns.job, desc(jobRuns.startedAt));
    // Some job finishes every couple of minutes; nothing for 15 means the worker is down or hung.
    const lastFinished = Math.max(0, ...runs.map((r) => r.finishedAt?.getTime() ?? 0));
    const worker = Date.now() - lastFinished < 15 * 60_000 ? "ok" : "stale";
    const body = { ok: worker === "ok", db: "ok", worker, lastFinishedAt: lastFinished ? new Date(lastFinished).toISOString() : null, time };
    return Response.json({ ...body, jobs: Object.fromEntries(runs.map((r) => [r.job, r])) }, { status: worker === "ok" ? 200 : 503 });
  } catch {
    // DB is reachable but job_runs is not (e.g. migrations not applied yet).
    return Response.json({ ok: false, db: "ok", time, error: "job_runs unavailable" }, { status: 503 });
  }
}
