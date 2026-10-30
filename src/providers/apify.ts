import { getSetting } from "@/lib/settings";
import { credential, ProviderLimitError, recordUsage, sleep, usageSince } from "./config";

/**
 * Apify (https://apify.com): runs public, logged-out scrapers ("actors") with
 * proxies handled for us. Free plan = $5 of usage a month. Every run's cost is
 * logged, and runs stop once settings.providers.apifyMonthlyBudgetUsd is spent.
 *
 * Key: APIFY_TOKEN (Console → Settings → API & Integrations).
 */

const API = "https://api.apify.com/v2";
const TERMINAL = new Set(["SUCCEEDED", "FAILED", "TIMED-OUT", "ABORTED"]);

/** Why Apify can't be used right now, or null when it can. */
export async function apifyUnavailable(): Promise<string | null> {
  const token = await credential("APIFY_TOKEN");
  if (!token) return "APIFY_TOKEN is not set";
  const [{ apifyMonthlyBudgetUsd: budget }, spent] = await Promise.all([getSetting("providers"), accountSpend(token)]);
  if (spent >= budget) return `Apify budget used: $${spent.toFixed(2)} of $${budget} this billing cycle`;
  return null;
}

let spendCache: { at: number; usd: number } | null = null;

/**
 * This billing cycle's spend as Apify reports it (free call, cached 2 min),
 * so runs made outside Ledo count too. Falls back to Ledo's own log.
 */
async function accountSpend(token: string): Promise<number> {
  if (spendCache && Date.now() - spendCache.at < 120_000) return spendCache.usd;
  try {
    const { data } = await call<{ data: { current?: { monthlyUsageUsd?: number } } }>("/users/me/limits", token);
    const usd = data.current?.monthlyUsageUsd ?? 0;
    spendCache = { at: Date.now(), usd };
    return usd;
  } catch {
    return (await usageSince("apify")).costUsd;
  }
}

interface RunInfo {
  id: string;
  status: string;
  defaultDatasetId: string;
  usageTotalUsd?: number;
  statusMessage?: string;
}

async function call<T>(path: string, token: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`${API}${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", ...init.headers },
    signal: AbortSignal.timeout(90_000),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`Apify ${res.status}: ${text.slice(0, 300)}`);
  return JSON.parse(text) as T;
}

/**
 * Start an actor, wait for it, and return its dataset items. Throws
 * ProviderLimitError when the budget is spent.
 */
export async function runActor<T = Record<string, unknown>>(
  actorId: string,
  input: Record<string, unknown>,
  opts: { operation: string; maxItems: number; timeoutSecs?: number },
): Promise<T[]> {
  const unavailable = await apifyUnavailable();
  if (unavailable) throw new ProviderLimitError(unavailable);
  const token = await credential("APIFY_TOKEN");
  const timeout = opts.timeoutSecs ?? 300;
  const actor = encodeURIComponent(actorId.trim().replace("/", "~"));

  let run: RunInfo;
  try {
    run = (
      await call<{ data: RunInfo }>(`/acts/${actor}/runs?timeout=${timeout}&maxItems=${opts.maxItems}`, token, {
        method: "POST",
        body: JSON.stringify(input),
      })
    ).data;
    const deadline = Date.now() + (timeout + 120) * 1000;
    while (!TERMINAL.has(run.status)) {
      if (Date.now() > deadline) throw new Error(`Apify run ${run.id} still ${run.status} after ${timeout}s`);
      run = (await call<{ data: RunInfo }>(`/actor-runs/${run.id}?waitForFinish=60`, token)).data;
      if (!TERMINAL.has(run.status)) await sleep(2000);
    }
  } catch (err) {
    await recordUsage("apify", opts.operation, { units: 0, ok: false, detail: err instanceof Error ? err.message : String(err) });
    throw err;
  }

  const items =
    run.status === "SUCCEEDED" || run.status === "TIMED-OUT"
      ? await call<T[]>(`/datasets/${run.defaultDatasetId}/items?clean=true&format=json&limit=${opts.maxItems}`, token)
      : [];
  // Apify fills in the cost a moment after the run ends.
  if (!run.usageTotalUsd) run = (await call<{ data: RunInfo }>(`/actor-runs/${run.id}`, token).catch(() => ({ data: run }))).data;
  await recordUsage("apify", opts.operation, {
    units: items.length,
    costUsd: run.usageTotalUsd ?? 0,
    ok: run.status === "SUCCEEDED",
    detail: `${actorId} ${run.status}${run.statusMessage ? `: ${run.statusMessage}` : ""}`,
  });
  spendCache = null; // re-read real spend before the next run
  if (run.status !== "SUCCEEDED" && items.length === 0) {
    throw new Error(`Apify ${actorId} ${run.status}${run.statusMessage ? `: ${run.statusMessage}` : ""}`);
  }
  return items;
}
