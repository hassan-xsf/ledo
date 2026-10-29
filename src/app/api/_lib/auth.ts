import { createHash, timingSafeEqual } from "node:crypto";
import { env } from "@/lib/env";
import { jsonError } from "./http";

/** Constant-time string comparison (hashing first makes the lengths equal). */
export function safeEqual(a: string, b: string): boolean {
  const ha = createHash("sha256").update(a).digest();
  const hb = createHash("sha256").update(b).digest();
  return timingSafeEqual(ha, hb);
}

/** True when `provided` matches a non-empty `secret`. */
export function matchesSecret(provided: string | null | undefined, secret: string): boolean {
  if (!secret || !provided) return false;
  return safeEqual(provided, secret);
}

/** The token from `Authorization: Bearer <token>`, if present. */
export function bearerToken(req: Request): string | null {
  const match = req.headers.get("authorization")?.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : null;
}

/** Decoded `Authorization: Basic` credentials, if present and well-formed. */
export function basicCredentials(req: Request): { user: string; password: string } | null {
  const match = req.headers.get("authorization")?.match(/^Basic\s+(.+)$/i);
  if (!match) return null;
  try {
    const decoded = Buffer.from(match[1].trim(), "base64").toString("utf8");
    const i = decoded.indexOf(":");
    if (i < 0) return null;
    return { user: decoded.slice(0, i), password: decoded.slice(i + 1) };
  } catch {
    return null;
  }
}

/**
 * Guard for machine routes (cron). Requires `Authorization: Bearer CRON_SECRET`.
 * Returns an error response to send, or null when the request is authorised.
 */
export function requireCronAuth(req: Request): Response | null {
  if (!env.CRON_SECRET) return jsonError(503, "CRON_SECRET is not configured");
  if (!matchesSecret(bearerToken(req), env.CRON_SECRET)) return jsonError(401, "Unauthorized");
  return null;
}

/**
 * Guard for the REST API. Accepts `Bearer CRON_SECRET`, or the dashboard's
 * admin Basic credentials (so a logged-in browser can call it too).
 */
export function requireApiAuth(req: Request): Response | null {
  if (matchesSecret(bearerToken(req), env.CRON_SECRET)) return null;
  const basic = basicCredentials(req);
  if (
    basic &&
    env.ADMIN_PASSWORD &&
    safeEqual(basic.user, env.ADMIN_USER) &&
    safeEqual(basic.password, env.ADMIN_PASSWORD)
  ) {
    return null;
  }
  if (!env.CRON_SECRET && !env.ADMIN_PASSWORD) return jsonError(503, "CRON_SECRET is not configured");
  return jsonError(401, "Unauthorized");
}
