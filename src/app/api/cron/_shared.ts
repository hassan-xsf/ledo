import type { JobTrigger } from "@/lib/pipeline/run-job";

/**
 * Scheduled callers (Vercel Cron sends `user-agent: vercel-cron/1.0`, others
 * can pass `?trigger=cron`) run as "cron", so the per-job on/off switches in
 * Settings apply to them. Everything else is an ad-hoc "api" run.
 */
export function triggerFor(req: Request, url: URL): JobTrigger {
  const ua = req.headers.get("user-agent") ?? "";
  return /^vercel-cron\//i.test(ua) || url.searchParams.get("trigger") === "cron" ? "cron" : "api";
}
