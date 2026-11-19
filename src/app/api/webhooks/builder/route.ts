import { z } from "zod";
import { handleBuilderCallback, parseBuilderResponse } from "@/lib/builder";
import { env } from "@/lib/env";
import { handleSocialBuilderCallback } from "@/lib/social/build";
import { handleDemoView } from "@/lib/builder/views";
import { bearerToken, matchesSecret } from "../../_lib/auth";
import { errorMessage, jsonError } from "../../_lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const leadIdSchema = z.union([
  z.number().int().positive(),
  z
    .string()
    .regex(/^\d+$/)
    .transform(Number),
]);
const text = z.union([z.string(), z.number()]).optional();

/**
 * Typed check of the fields we read. Unknown fields are allowed; status/url/id
 * aliases (state, demoUrl, buildId, a `data` envelope…) are normalised by the
 * builder's own parseBuilderResponse, so polling and webhooks agree.
 */
const bodySchema = z.looseObject({
  jobId: text,
  id: text,
  leadId: leadIdSchema.optional(),
  lead_id: leadIdSchema.optional(),
  status: z.string().optional(),
  url: z.string().optional(),
  demoUrl: z.string().optional(),
  error: z.unknown().optional(),
  event: z.string().optional(),
  videoUrl: z.string().optional(),
});

/** `{ data: {...} }` / `{ result: {...} }` envelopes, as the builder client accepts. */
function unwrap(body: Record<string, unknown>): Record<string, unknown> {
  for (const key of ["data", "result", "build", "job"]) {
    const inner = body[key];
    if (inner && typeof inner === "object" && !Array.isArray(inner)) return { ...body, ...(inner as object) };
  }
  return body;
}

function authorised(req: Request): boolean {
  const secret = env.BUILDER_WEBHOOK_SECRET;
  return matchesSecret(req.headers.get("x-ledo-secret"), secret) || matchesSecret(bearerToken(req), secret);
}

/**
 * POST /api/webhooks/builder — the website builder reports a finished build.
 * Auth: `x-ledo-secret: BUILDER_WEBHOOK_SECRET` (or `Authorization: Bearer …`).
 * Body: `{ jobId, leadId, status: "ready" | "failed", url?, error? }`.
 *
 * Social store demos call back on `?kind=social` (leadId is a social lead id)
 * and may also send `videoUrl` (screen recording) and `{ status|event: "viewed" }`
 * when the seller opens the demo.
 *
 * Without `kind`, `{ event: "viewed", slug|host, …visitor }` is a demo page view (Kyne Studio
 * sends one per open): matched by demo slug, stored as a demo_viewed event (see lib/builder/views).
 */
export async function POST(req: Request): Promise<Response> {
  if (!env.BUILDER_WEBHOOK_SECRET) return jsonError(503, "BUILDER_WEBHOOK_SECRET is not configured");
  if (!authorised(req)) return jsonError(401, "Unauthorized");

  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return jsonError(400, "Body must be JSON");
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return jsonError(400, "Body must be a JSON object");

  const parsed = bodySchema.safeParse(unwrap(raw as Record<string, unknown>));
  if (!parsed.success) return jsonError(400, "Invalid payload", { issues: z.treeifyError(parsed.error) });
  const leadId = parsed.data.leadId ?? parsed.data.lead_id;
  const social = new URL(req.url).searchParams.get("kind") === "social";
  const viewed = parsed.data.event === "viewed" || parsed.data.status?.toLowerCase() === "viewed";
  if (viewed && !social) {
    try {
      const outcome = await handleDemoView(parsed.data);
      return Response.json(outcome, { status: outcome.ok ? 200 : 404 });
    } catch (err) {
      return jsonError(500, errorMessage(err));
    }
  }
  const result = parseBuilderResponse(raw);
  if (!result.jobId && !leadId) return jsonError(400, "jobId (or id) or leadId is required");

  if (social) {
    if (!viewed && result.status === "pending") return Response.json({ ok: true, message: "Build still in progress; ignored" }, { status: 202 });
    try {
      const outcome = await handleSocialBuilderCallback({
        jobId: result.jobId,
        leadId,
        status: viewed ? "viewed" : (result.status as "ready" | "failed"),
        url: result.url,
        videoUrl: parsed.data.videoUrl,
        error: result.error,
      });
      return Response.json(outcome, { status: outcome.ok ? 200 : 404 });
    } catch (err) {
      return jsonError(500, errorMessage(err));
    }
  }

  if (result.status === "pending") {
    return Response.json({ ok: true, message: "Build still in progress; ignored" }, { status: 202 });
  }

  try {
    const outcome = await handleBuilderCallback({
      jobId: result.jobId,
      leadId,
      status: result.status,
      url: result.url,
      error: result.error,
    });
    // ok:false means no lead matched the jobId/leadId.
    return Response.json(outcome, { status: outcome.ok ? 200 : 404 });
  } catch (err) {
    return jsonError(500, errorMessage(err));
  }
}
