import { getSetting } from "@/lib/settings";
import { credentialList, ProviderLimitError, recordUsage, sleep, usageSince } from "./config";

/**
 * Apify (https://apify.com): runs public, logged-out scrapers ("actors") with
 * proxies handled for us. Free plan = $5 of usage a month. Every run's cost is
 * logged, and runs stop once settings.providers.apifyMonthlyBudgetUsd is spent.
 *
 * Key: APIFY_TOKEN (Console → Settings → API & Integrations). Several tokens
 * ("tok1, tok2") rotate: each run uses the account with the least spend, and
 * the budget applies per account.
 */

const API = "https://api.apify.com/v2";
const TERMINAL = new Set(["SUCCEEDED", "FAILED", "TIMED-OUT", "ABORTED"]);

/** The account to run on next (least spent, under budget), or why none can be used. */
async function pickToken(): Promise<{ token: string } | { reason: string }> {
  const tokens = await credentialList("APIFY_TOKEN");
  if (!tokens.length) return { reason: "APIFY_TOKEN is not set" };
  const { apifyMonthlyBudgetUsd: budget } = await getSetting("providers");
  const spends = await Promise.all(tokens.map(async (token) => ({ token, usd: await accountSpend(token, tokens.length) })));
  const open = spends.filter((s) => s.usd < budget).sort((a, b) => a.usd - b.usd);
  if (!open.length) return { reason: `Apify budget used on all ${tokens.length} account(s): $${budget} each this billing cycle` };
  return { token: open[0].token };
}

/** Why Apify can't be used right now, or null when it can. */
export async function apifyUnavailable(): Promise<string | null> {
  const pick = await pickToken();
  return "reason" in pick ? pick.reason : null;
}

const spendCache = new Map<string, { at: number; usd: number }>();

/**
 * This billing cycle's spend as Apify reports it (free call, cached 2 min),
 * so runs made outside Ledo count too. Falls back to Ledo's own log, split
 * evenly across accounts.
 */
async function accountSpend(token: string, accounts: number): Promise<number> {
  const hit = spendCache.get(token);
  if (hit && Date.now() - hit.at < 120_000) return hit.usd;
  try {
    const { data } = await call<{ data: { current?: { monthlyUsageUsd?: number } } }>("/users/me/limits", token);
    const usd = data.current?.monthlyUsageUsd ?? 0;
    spendCache.set(token, { at: Date.now(), usd });
    return usd;
  } catch {
    return (await usageSince("apify")).costUsd / accounts;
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
  const pick = await pickToken();
  if ("reason" in pick) throw new ProviderLimitError(pick.reason);
  const { token } = pick;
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
  spendCache.delete(token); // re-read real spend before the next run
  if (run.status !== "SUCCEEDED" && items.length === 0) {
    throw new Error(`Apify ${actorId} ${run.status}${run.statusMessage ? `: ${run.statusMessage}` : ""}`);
  }
  return items;
}
