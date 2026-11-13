"use server";

import { eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import cron from "node-cron";
import { db } from "@/db";
import { socialSources } from "@/db/schema";
import { JOBS } from "@/lib/pipeline/registry";
import { runJob } from "@/lib/pipeline/run-job";
import { DEFAULT_SETTINGS, getSetting, saveSetting, type Settings } from "@/lib/settings";
import { JOB_NAMES, SOCIAL_PLATFORMS, SOCIAL_SOURCE_TYPES, type SocialPlatform, type SocialSourceType } from "@/lib/types";
import { PROVIDERS } from "@/providers";
import { fail, ok, toFailure, type ActionResult } from "./result";

const text = (fd: FormData, k: string) => String(fd.get(k) ?? "").trim();
const list = (fd: FormData, k: string) => [...new Set(text(fd, k).split(/[\n,]+/).map((s) => s.trim()).filter(Boolean))];

/**
 * Read a flat settings object back from a form, using `defaults` for the
 * shape: numbers must be finite and >= 0, checkboxes are "on", arrays are
 * one item per line or comma separated.
 */
function parseLike<T extends Record<string, unknown>>(defaults: T, fd: FormData): { value: T } | { error: string } {
  const out: Record<string, unknown> = {};
  for (const [key, def] of Object.entries(defaults)) {
    if (typeof def === "number") {
      const n = Number(fd.get(key));
      if (!Number.isFinite(n) || n < 0) return { error: `${key}: must be a number ≥ 0` };
      out[key] = n;
    } else if (typeof def === "boolean") {
      out[key] = fd.get(key) === "on";
    } else if (Array.isArray(def)) {
      out[key] = list(fd, key);
    } else {
      out[key] = text(fd, key);
    }
  }
  return { value: out as T };
}

function refresh() {
  revalidatePath("/settings");
  revalidatePath("/social");
  revalidatePath("/jobs");
}

export async function saveSocialSettings(_prev: ActionResult | null, fd: FormData): Promise<ActionResult> {
  const parsed = parseLike(DEFAULT_SETTINGS.social, fd);
  if ("error" in parsed) return fail(parsed.error);
  const v = parsed.value;
  if (v.maxFollowers <= v.minFollowers) return fail("Max followers must be above min followers");
  if (v.minAiConfidence > 1) return fail("AI confidence is between 0 and 1");
  if (!/^\d{1,4}$/.test(v.defaultDialCode)) return fail("Dial code is digits only, e.g. 92");
  try {
    await saveSetting("social", v);
    refresh();
    return ok("Social lead settings saved");
  } catch (err) {
    return toFailure(err);
  }
}

export async function saveSocialTemplates(_prev: ActionResult | null, fd: FormData): Promise<ActionResult> {
  const value = Object.fromEntries(
    Object.keys(DEFAULT_SETTINGS.socialTemplates).map((k) => [k, String(fd.get(k) ?? "").replace(/\r\n/g, "\n").trim()]),
  ) as Settings["socialTemplates"];
  for (const [k, v] of Object.entries(value)) {
    if (!v) return fail(`${k} is empty`);
    if (k !== "emailSubject" && !v.includes("{{demoUrl}}")) return fail(`${k} must include {{demoUrl}}`);
  }
  try {
    await saveSetting("socialTemplates", value);
    refresh();
    return ok("Message templates saved");
  } catch (err) {
    return toFailure(err);
  }
}

export async function saveProviderSettings(_prev: ActionResult | null, fd: FormData): Promise<ActionResult> {
  const parsed = parseLike(DEFAULT_SETTINGS.providers as Record<string, unknown>, fd);
  if ("error" in parsed) return fail(parsed.error);
  const v = parsed.value as Settings["providers"];
  if (!["duckduckgo", "searxng", "serper", "serpapi", "brave"].includes(v.search)) return fail("Unknown search provider");
  if (!["graph", "direct", "custom"].includes(v.instagramProfiles) || !["direct", "custom"].includes(v.facebookPages)) return fail("Unknown profile provider");
  try {
    await saveSetting("providers", v);
    refresh();
    return ok("Provider settings saved");
  } catch (err) {
    return toFailure(err);
  }
}

/** Blank inputs keep the stored key; "clear_<NAME>" removes it (env fallback applies again). */
export async function saveProviderKeys(_prev: ActionResult | null, fd: FormData): Promise<ActionResult> {
  try {
    const keys = { ...(await getSetting("providerKeys")) };
    let changed = 0;
    for (const { name } of PROVIDERS.flatMap((p) => p.keys)) {
      const value = text(fd, name);
      if (fd.get(`clear_${name}`) === "on") {
        if (keys[name]) changed++;
        delete keys[name];
      } else if (value) {
        keys[name] = value;
        changed++;
      }
    }
    await saveSetting("providerKeys", keys);
    refresh();
    return ok(changed ? `Updated ${changed} key(s)` : "Nothing changed");
  } catch (err) {
    return toFailure(err);
  }
}

export async function saveSchedules(_prev: ActionResult | null, fd: FormData): Promise<ActionResult> {
  const schedules: Settings["schedules"] = {};
  const enabled = {} as Settings["jobsEnabled"];
  for (const job of JOB_NAMES) {
    const expr = text(fd, `schedule_${job}`).replace(/\s+/g, " ");
    if (expr && expr !== JOBS[job].schedule) {
      if (!cron.validate(expr) || expr.split(" ").length !== 5) return fail(`${JOBS[job].label}: "${expr}" is not a 5-field cron expression`);
      schedules[job] = expr;
    }
    enabled[job] = fd.get(`enabled_${job}`) === "on";
  }
  try {
    await Promise.all([saveSetting("schedules", schedules), saveSetting("jobsEnabled", enabled)]);
    refresh();
    return ok("Schedules saved. The worker picks them up within a minute");
  } catch (err) {
    return toFailure(err);
  }
}

// ── Sources ─────────────────────────────────────────────────────────────────

export async function saveSocialSource(_prev: ActionResult | null, fd: FormData): Promise<ActionResult> {
  const id = Number(fd.get("id")) || null;
  const type = text(fd, "type") as SocialSourceType;
  const platform = text(fd, "platform") as SocialPlatform;
  const values = {
    name: text(fd, "name").slice(0, 120),
    type,
    platform,
    niche: text(fd, "niche").slice(0, 120) || null,
    country: text(fd, "country").toUpperCase().slice(0, 2) || null,
    city: text(fd, "city").slice(0, 120) || null,
    keywords: list(fd, "keywords").map((k) => (type === "hashtag" ? k.replace(/^#/, "") : k)).slice(0, 50),
    accounts: list(fd, "accounts").map((a) => a.replace(/^@/, "")).slice(0, 50),
    maxPerRun: Math.min(200, Math.max(1, Number(fd.get("maxPerRun")) || 25)),
    active: fd.get("active") === "on",
  };
  if (!values.name) return fail("Name is required");
  if (!SOCIAL_SOURCE_TYPES.includes(type)) return fail("Pick a source type");
  if (!SOCIAL_PLATFORMS.includes(platform)) return fail("Pick a platform");
  if (type === "hashtag" && platform !== "instagram") return fail("Hashtag sources are Instagram only");
  if (type === "accounts" && platform !== "instagram") return fail("Account sources are Instagram only");
  if (type === "ad_library" && platform !== "facebook") return fail("Ad Library sources are Facebook only");
  if (type === "ad_library" && !values.country) return fail("Ad Library needs a 2-letter country code");
  if (type === "accounts" ? !values.accounts.length : !values.keywords.length) {
    return fail(type === "accounts" ? "Add at least one account" : "Add at least one keyword");
  }
  try {
    if (id) await db.update(socialSources).set(values).where(eq(socialSources.id, id));
    else await db.insert(socialSources).values(values);
    refresh();
    return ok(id ? "Source updated" : "Source added");
  } catch (err) {
    return toFailure(err);
  }
}

export async function toggleSocialSource(_prev: ActionResult | null, fd: FormData): Promise<ActionResult> {
  const id = Number(fd.get("id"));
  try {
    await db.update(socialSources).set({ active: fd.get("active") === "true" }).where(eq(socialSources.id, id));
    refresh();
    return ok();
  } catch (err) {
    return toFailure(err);
  }
}

export async function deleteSocialSource(_prev: ActionResult | null, fd: FormData): Promise<ActionResult> {
  const id = Number(fd.get("id"));
  try {
    await db.delete(socialSources).where(eq(socialSources.id, id));
    refresh();
    return ok("Source deleted; its leads stay");
  } catch (err) {
    return toFailure(err);
  }
}

export async function runSocialSource(_prev: ActionResult | null, fd: FormData): Promise<ActionResult> {
  const id = Number(fd.get("id"));
  try {
    const r = await runJob("social-discover", "manual", { campaignId: id });
    refresh();
    if (r.status === "skipped") return fail(r.message ?? "Skipped");
    return r.status === "error" ? fail(r.message ?? "Failed") : ok(r.message ?? `${r.succeeded} new`);
  } catch (err) {
    return toFailure(err);
  }
}
