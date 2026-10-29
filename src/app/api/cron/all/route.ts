import { runJob, type RunJobOutcome } from "@/lib/pipeline/run-job";
import { JOB_NAMES, type JobName } from "@/lib/types";
import { requireCronAuth } from "../../_lib/auth";
import { errorMessage, jobOptionsFromUrl, jsonError } from "../../_lib/http";
import { triggerFor } from "../_shared";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * GET|POST /api/cron/all?limit=&leadId=&campaignId=
 * Runs every job once, in pipeline order (discover → scrape → build →
 * build-poll → outreach). A failing job does not stop the ones after it.
 */
async function handler(req: Request): Promise<Response> {
  const denied = requireCronAuth(req);
  if (denied) return denied;

  const url = new URL(req.url);
  const parsed = jobOptionsFromUrl(url);
  if ("error" in parsed) return jsonError(400, parsed.error);
  const trigger = triggerFor(req, url);

  const results: (RunJobOutcome & { job: JobName })[] = [];
  for (const job of JOB_NAMES) {
    try {
      results.push({ job, ...(await runJob(job, trigger, parsed.opts)) });
    } catch (err) {
      results.push({ job, runId: null, status: "error", processed: 0, succeeded: 0, failed: 0, message: errorMessage(err) });
    }
  }

  const ok = results.every((r) => r.status !== "error");
  return Response.json({ ok, results }, { status: ok ? 200 : 500 });
}

export { handler as GET, handler as POST };
