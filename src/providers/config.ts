import { and, eq, gte, sql } from "drizzle-orm";
import { db } from "@/db";
import { providerUsage } from "@/db/schema";
import { getSetting } from "@/lib/settings";

/**
 * Shared plumbing for every third-party provider: credentials (Settings →
 * Providers first, then the env variable of the same name) and a usage log
 * that budgets and the Providers tab read.
 */

export async function credential(name: string): Promise<string> {
  const keys = await getSetting("providerKeys");
  return keys[name]?.trim() || process.env[name]?.trim() || "";
}

/** Several keys in one setting ("key1, key2"), for providers we rotate through. */
export async function credentialList(name: string): Promise<string[]> {
  return (await credential(name)).split(/[\s,]+/).filter(Boolean);
}

/** Thrown when a provider's monthly budget or daily limit is used up. Jobs stop calling it. */
export class ProviderLimitError extends Error {}

export async function recordUsage(
  provider: string,
  operation: string,
  opts: { units?: number; costUsd?: number; ok?: boolean; detail?: string } = {},
) {
  try {
    await db.insert(providerUsage).values({
      provider,
      operation,
      units: opts.units ?? 1,
      costUsd: opts.costUsd ?? 0,
      ok: opts.ok ?? true,
      detail: opts.detail?.slice(0, 500),
    });
  } catch (err) {
    console.warn(`[providers] usage not recorded: ${err instanceof Error ? err.message : String(err)}`);
  }
}

export interface UsageTotals {
  calls: number;
  units: number;
  costUsd: number;
}

/** Usage since `since` (default: start of this UTC month). */
export async function usageSince(provider: string, since = startOfMonthUtc()): Promise<UsageTotals> {
  const [row] = await db
    .select({
      calls: sql<number>`count(*)::int`.mapWith(Number),
      units: sql<number>`coalesce(sum(${providerUsage.units}), 0)::int`.mapWith(Number),
      costUsd: sql<number>`coalesce(sum(${providerUsage.costUsd}), 0)::float`.mapWith(Number),
    })
    .from(providerUsage)
    .where(and(eq(providerUsage.provider, provider), gte(providerUsage.createdAt, since)));
  return row ?? { calls: 0, units: 0, costUsd: 0 };
}

/**
 * How much of a monthly limit may be used by now, so it lasts the whole month:
 * limit × (elapsed + 1 day) / month length. Unused allowance rolls forward.
 */
export function pacedAllowance(limit: number, now = new Date()): number {
  const start = startOfMonthUtc(now).getTime();
  const end = Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1);
  return Math.floor((limit * Math.min(now.getTime() - start + 86_400_000, end - start)) / (end - start));
}

export function startOfMonthUtc(now = new Date()): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

export function startOfDayUtc(now = new Date()): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36";
