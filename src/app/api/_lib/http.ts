import type { JobOptions } from "@/lib/types";

/** JSON error body: `{ ok: false, error }`. */
export function jsonError(status: number, error: string, extra?: Record<string, unknown>): Response {
  return Response.json({ ok: false, error, ...extra }, { status });
}

/** Parse a positive integer query/path value; undefined when absent, null when invalid. */
export function parsePositiveInt(value: string | null | undefined): number | undefined | null {
  if (value === null || value === undefined || value === "") return undefined;
  if (!/^\d+$/.test(value)) return null;
  const n = Number(value);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

/** Read `limit`, `leadId` and `campaignId` from the query string. */
export function jobOptionsFromUrl(url: URL): { opts: JobOptions } | { error: string } {
  const opts: JobOptions = {};
  for (const key of ["limit", "leadId", "campaignId"] as const) {
    const n = parsePositiveInt(url.searchParams.get(key));
    if (n === null) return { error: `"${key}" must be a positive integer` };
    if (n !== undefined) opts[key] = n;
  }
  return { opts };
}

/** Error message without a stack trace, safe to return to API clients. */
export function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** decodeURIComponent that returns the input unchanged if it is not valid encoding. */
export function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}
