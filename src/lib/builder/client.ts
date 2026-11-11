import { env } from "@/lib/env";
import { getSetting, themeFor } from "@/lib/settings";
import type { Branding } from "@/lib/types";

/**
 * What Ledo POSTs (as JSON) to BUILDER_API_URL, with
 * `Authorization: Bearer <BUILDER_API_KEY>`.
 *
 * The builder should create the demo site at `https://<slug>.<DEMO_BASE_DOMAIN>`
 * and answer in one of two ways:
 *
 *   Sync  (site already live):  200 { "status": "ready", "url": "https://…", "jobId": "…" }
 *   Async (build in progress):  202 { "status": "pending", "jobId": "abc123" }
 *
 * Field names are matched loosely (see `parseBuilderResponse`): the URL may be
 * `url | demoUrl | siteUrl | previewUrl | deploymentUrl`, the id
 * `jobId | id | buildId | taskId`, and the object may be wrapped in `data`/`result`.
 *
 * For async builds Ledo learns the outcome either by polling
 * BUILDER_STATUS_URL (with `{jobId}` substituted; GET, same bearer auth,
 * same response shape) or from the builder POSTing to `callbackUrl`:
 *
 *   POST <callbackUrl>   header  x-ledo-secret: <BUILDER_WEBHOOK_SECRET>
 *   { "jobId": "abc123", "leadId": 42, "status": "ready", "url": "https://…" }
 *   { "jobId": "abc123", "leadId": 42, "status": "failed", "error": "why" }
 */
export interface BuildRequest {
  /** Ledo's lead id. Echo it back in the webhook. */
  leadId: number;
  /** DNS-safe, unique across leads, e.g. "sophora-landscape-demo". */
  slug: string;
  /** Subdomain label to deploy on (same as slug). */
  subdomain: string;
  /** Host Ledo expects the demo on, e.g. "sophora-landscape-demo.kyne.dev". */
  host: string;
  /** Full URL Ledo expects, e.g. "https://sophora-landscape-demo.kyne.dev". */
  expectedUrl: string;
  businessName: string;
  /** e.g. "landscaping"; null when unknown. */
  niche: string | null;
  /** The lead's current website, to pull more copy/images from if needed. */
  websiteUrl: string;
  /** Bare domain of the current site, e.g. "sophoralandscape.com". */
  domain: string;
  contact: {
    email: string | null;
    /** Every address found on the site. */
    emails: string[];
    phone: string | null;
    address: string | null;
  };
  /** Google rating and review count, when known. */
  rating: number | null;
  reviewCount: number | null;
  /** Everything scraped from the site: logo, colours, fonts, services, images… */
  branding: Branding | null;
  /** Where to POST the build result. */
  callbackUrl: string;
  /** Header the webhook must carry, with `callbackSecret` as its value. */
  callbackSecretHeader: "x-ledo-secret";
  /** BUILDER_WEBHOOK_SECRET; omitted when not configured. */
  callbackSecret?: string;
}

export type BuildStatus = "pending" | "ready" | "failed";

export type BuildResponse =
  | { status: "ready"; url: string; jobId?: string }
  | { status: "pending"; jobId: string };

export interface BuildStatusResponse {
  status: BuildStatus;
  url?: string;
  error?: string;
}

// Kyne Studio generates and publishes in the same call (AI + image copies): 10-60s.
const REQUEST_TIMEOUT_MS = 120_000;
const STATUS_TIMEOUT_MS = 15_000;

/** True when builds can be requested (real API configured, or mock mode). */
export function builderConfigured(): boolean {
  return env.BUILDER_MOCK || env.BUILDER_API_URL.trim() !== "";
}

/** True when async builds can be polled (status URL configured, or mock mode). */
export function statusPollingConfigured(): boolean {
  return env.BUILDER_MOCK || env.BUILDER_STATUS_URL.trim() !== "";
}

/** "sophora-landscape-demo" -> "https://sophora-landscape-demo.kyne.dev" */
export function demoUrlForSlug(slug: string): string {
  return `https://${slug}.${env.DEMO_BASE_DOMAIN}`;
}

/** Ask the builder for a demo site. Throws on transport errors, non-2xx and unusable bodies. */
export async function requestBuild(
  payload: Pick<BuildRequest, "slug" | "expectedUrl"> & { niche?: string | null; kind?: string },
): Promise<BuildResponse> {
  // Which Kyne theme family builds it (Settings → Niches).
  const category = themeFor(await getSetting("niches"), payload.niche, payload.kind === "social_store" ? "social" : "website");
  if (env.BUILDER_MOCK) {
    return { status: "ready", url: demoUrlForSlug(payload.slug), jobId: `mock-${payload.slug}` };
  }
  if (!env.BUILDER_API_URL) throw new Error("BUILDER_API_URL is not configured");

  const body = await callBuilder(env.BUILDER_API_URL, {
    method: "POST",
    body: JSON.stringify({ ...payload, category }),
    timeoutMs: REQUEST_TIMEOUT_MS,
  });
  const parsed = parseBuilderResponse(body.data, body.status);

  if (parsed.status === "failed") {
    throw new Error(`Builder rejected the build: ${parsed.error ?? "no reason given"}`);
  }
  if (parsed.status === "ready") {
    return { status: "ready", url: parsed.url ?? payload.expectedUrl, jobId: parsed.jobId };
  }
  // Pending without an id: the slug is unique, so it doubles as the job id.
  return { status: "pending", jobId: parsed.jobId ?? payload.slug };
}

/** Poll an async build. Throws on transport errors and non-2xx. */
export async function getBuildStatus(jobId: string): Promise<BuildStatusResponse> {
  if (env.BUILDER_MOCK) {
    const slug = jobId.startsWith("mock-") ? jobId.slice(5) : null;
    return { status: "ready", url: slug ? demoUrlForSlug(slug) : undefined };
  }
  if (!env.BUILDER_STATUS_URL) throw new Error("BUILDER_STATUS_URL is not configured");

  const url = env.BUILDER_STATUS_URL.replace(/\{jobId\}/g, encodeURIComponent(jobId));
  const body = await callBuilder(url, { method: "GET", timeoutMs: STATUS_TIMEOUT_MS });
  const parsed = parseBuilderResponse(body.data, body.status);
  return { status: parsed.status, url: parsed.url, error: parsed.error };
}

interface ParsedBuilderResponse {
  status: BuildStatus;
  url?: string;
  jobId?: string;
  error?: string;
}

const READY = /^(ready|done|complete|completed|success|succeeded|successful|live|deployed|published|finished|ok)$/;
const FAILED = /^(failed|failure|error|errored|cancel+ed|aborted|rejected|timeout|timed_out)$/;

/**
 * Normalise whatever the builder returned. Without an explicit status, a URL
 * means ready and anything else means pending; HTTP 202 means pending.
 */
export function parseBuilderResponse(data: unknown, httpStatus = 200): ParsedBuilderResponse {
  if (typeof data === "string") {
    const url = normalizeUrl(data.trim());
    return url ? { status: "ready", url } : { status: "pending" };
  }
  const obj = unwrap(data);
  const url = normalizeUrl(pick(obj, ["url", "demoUrl", "demo_url", "siteUrl", "site_url", "previewUrl", "preview_url", "deploymentUrl", "deployment_url", "liveUrl"]));
  const jobId = pick(obj, ["jobId", "job_id", "buildId", "build_id", "taskId", "task_id", "id"]);
  const rawError = obj.error ?? obj.message ?? obj.reason;
  const error = typeof rawError === "string" ? rawError : rawError ? JSON.stringify(rawError) : undefined;

  const rawStatus = pick(obj, ["status", "state", "buildStatus", "build_status"])?.toLowerCase().replace(/[\s-]+/g, "_");
  let status: BuildStatus;
  if (rawStatus && READY.test(rawStatus)) status = "ready";
  else if (rawStatus && FAILED.test(rawStatus)) status = "failed";
  else if (rawStatus) status = "pending";
  else if (obj.success === false || (obj.error && !url)) status = "failed";
  else status = url && httpStatus !== 202 ? "ready" : "pending";

  return { status, url, jobId, error: status === "failed" ? error : undefined };
}

/** Accept { data: {...} } / { result: {...} } / { build: {...} } envelopes. */
function unwrap(data: unknown): Record<string, unknown> {
  if (!data || typeof data !== "object") return {};
  const obj = data as Record<string, unknown>;
  for (const key of ["data", "result", "build", "job"]) {
    const inner = obj[key];
    if (inner && typeof inner === "object" && !Array.isArray(inner)) return { ...obj, ...(inner as object) };
  }
  return obj;
}

function pick(obj: Record<string, unknown>, keys: string[]): string | undefined {
  for (const k of keys) {
    const v = obj[k];
    if (typeof v === "string" && v.trim()) return v.trim();
    if (typeof v === "number") return String(v);
  }
  return undefined;
}

/** "foo.kyne.dev" -> "https://foo.kyne.dev"; non-URLs -> undefined. */
function normalizeUrl(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const candidate = /^https?:\/\//i.test(value) ? value : `https://${value}`;
  try {
    const u = new URL(candidate);
    return u.hostname.includes(".") && !/\s/.test(value) ? u.toString().replace(/\/$/, "") : undefined;
  } catch {
    return undefined;
  }
}

async function callBuilder(
  url: string,
  opts: { method: "GET" | "POST"; body?: string; timeoutMs: number },
): Promise<{ status: number; data: unknown }> {
  let res: Response;
  try {
    res = await fetch(url, {
      method: opts.method,
      body: opts.body,
      headers: {
        Accept: "application/json",
        ...(opts.body ? { "Content-Type": "application/json" } : {}),
        ...(env.BUILDER_API_KEY ? { Authorization: `Bearer ${env.BUILDER_API_KEY}` } : {}),
      },
      signal: AbortSignal.timeout(opts.timeoutMs),
    });
  } catch (err) {
    const name = err instanceof Error ? err.name : "";
    if (name === "TimeoutError" || name === "AbortError") {
      throw new Error(`Builder API timed out after ${opts.timeoutMs / 1000}s (${opts.method} ${url})`);
    }
    const cause = err instanceof Error && err.cause instanceof Error ? `: ${err.cause.message}` : "";
    throw new Error(`Builder API unreachable (${opts.method} ${url}): ${err instanceof Error ? err.message : err}${cause}`);
  }

  const text = await res.text();
  if (!res.ok) {
    throw new Error(`Builder API ${res.status} ${res.statusText} (${opts.method} ${url}): ${text.slice(0, 300) || "empty body"}`);
  }
  if (!text.trim()) return { status: res.status, data: {} };
  try {
    return { status: res.status, data: JSON.parse(text) };
  } catch {
    return { status: res.status, data: text };
  }
}
