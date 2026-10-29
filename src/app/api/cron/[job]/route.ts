import { runJob } from "@/lib/pipeline/run-job";
import { JOB_NAMES, type JobName } from "@/lib/types";
import { requireCronAuth } from "../../_lib/auth";
import { errorMessage, jobOptionsFromUrl, jsonError } from "../../_lib/http";
import { triggerFor } from "../_shared";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

type Ctx = { params: Promise<{ job: string }> };

/**
 * GET|POST /api/cron/:job?limit=&leadId=&campaignId=
 * Runs one job (see JOBS in src/lib/pipeline/registry.ts) and returns its outcome.
 */
async function handler(req: Request, { params }: Ctx): Promise<Response> {
  const denied = requireCronAuth(req);
  if (denied) return denied;

  const { job } = await params;
  if (!(JOB_NAMES as readonly string[]).includes(job)) {
    return jsonError(404, `Unknown job "${job}"`, { jobs: [...JOB_NAMES, "all"] });
  }

  const url = new URL(req.url);
  const parsed = jobOptionsFromUrl(url);
  if ("error" in parsed) return jsonError(400, parsed.error);

  try {
    const outcome = await runJob(job as JobName, triggerFor(req, url), parsed.opts);
    return Response.json(
      { ok: outcome.status !== "error", job, ...outcome },
      { status: outcome.status === "error" ? 500 : 200 },
    );
  } catch (err) {
    // runJob records its own failures; this only catches e.g. the DB being down.
    return jsonError(500, errorMessage(err), { job });
  }
}

export { handler as GET, handler as POST };
