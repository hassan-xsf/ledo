import { desc, sql } from "drizzle-orm";
import { db } from "@/db";
import { jobRuns } from "@/db/schema";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/health — public liveness check. Pings the database and reports the
 * latest run of each job (status and counts only, never error text).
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
    return Response.json({ ok: true, db: "ok", time, jobs: Object.fromEntries(runs.map((r) => [r.job, r])) });
  } catch {
    // DB is reachable but job_runs is not (e.g. migrations not applied yet).
    return Response.json({ ok: false, db: "ok", time, error: "job_runs unavailable" }, { status: 503 });
  }
}
