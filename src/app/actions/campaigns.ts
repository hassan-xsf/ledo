"use server";

import { eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { db } from "@/db";
import { campaigns } from "@/db/schema";
import { suggestCampaigns } from "@/lib/discovery/ideas";
import { getSetting, nicheNames } from "@/lib/settings";
import { runJob } from "@/lib/pipeline/run-job";
import { fail, ok, toFailure, zodMessage, type ActionResult } from "./result";

const campaignSchema = z.object({
  id: z.coerce.number().int().positive().optional(),
  name: z.string().trim().min(1, "Required").max(120),
  niche: z.string().trim().min(1, "Required").max(120),
  location: z.string().trim().min(1, "Required").max(160),
  query: z
    .string()
    .trim()
    .max(300)
    .transform((v) => v || null),
  maxLeadsPerRun: z.coerce.number().int().min(1, "At least 1").max(500, "At most 500"),
  active: z.boolean(),
});

function revalidate() {
  revalidatePath("/campaigns");
  revalidatePath("/leads");
  revalidatePath("/");
}

const idOf = (fd: FormData) => {
  const n = Number(fd.get("id"));
  return Number.isInteger(n) && n > 0 ? n : null;
};

export async function saveCampaign(_prev: ActionResult | null, fd: FormData): Promise<ActionResult> {
  // Only niches the website builder has themes for (Settings → Niches).
  const allowed = nicheNames(await getSetting("niches"), "website");
  const unsupported = String(fd.get("niche") ?? "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter((n) => n && !allowed.includes(n));
  if (unsupported.length) return fail(`Not offered yet: ${unsupported.join(", ")}. Supported: ${allowed.join(", ")} (Settings → Niches)`);
  // New campaigns: "niche1, niche2" × one location per line → one campaign per pair.
  if (!fd.get("id")) {
    const niches = String(fd.get("niche") ?? "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
    const locations = String(fd.get("location") ?? "").split("\n").map((s) => s.trim()).filter(Boolean);
    if (niches.length * locations.length > 1) {
      if (String(fd.get("query") ?? "").trim()) return fail("Search query override only works for a single campaign");
      const max = Number(fd.get("maxLeadsPerRun") ?? 20);
      if (!(Number.isInteger(max) && max >= 1 && max <= 500)) return fail("Max new leads per run must be 1-500");
      try {
        const existing = new Set((await db.select().from(campaigns)).map((c) => `${c.niche}|${c.location}`.toLowerCase()));
        const rows = niches
          .flatMap((niche) => locations.map((location) => ({ niche, location })))
          .filter((r) => !existing.has(`${r.niche}|${r.location}`.toLowerCase()))
          .map((r) => ({ ...r, name: `${r.niche} · ${r.location}`, maxLeadsPerRun: max, active: fd.get("active") === "on" }));
        if (rows.length) await db.insert(campaigns).values(rows);
        revalidate();
        return ok(`Created ${rows.length} campaigns${rows.length < niches.length * locations.length ? " (skipped ones that already exist)" : ""}`);
      } catch (err) {
        return toFailure(err);
      }
    }
  }
  const parsed = campaignSchema.safeParse({
    id: fd.get("id") || undefined,
    name: String(fd.get("name") ?? "").trim() || `${String(fd.get("niche") ?? "").trim()} · ${String(fd.get("location") ?? "").trim()}`,
    niche: String(fd.get("niche") ?? "").trim().toLowerCase(),
    location: String(fd.get("location") ?? "").trim(),
    query: fd.get("query") ?? "",
    maxLeadsPerRun: fd.get("maxLeadsPerRun") ?? 20,
    active: fd.get("active") === "on",
  });
  if (!parsed.success) return fail(zodMessage(parsed.error));
  const { id, ...values } = parsed.data;
  try {
    if (id) {
      const updated = await db.update(campaigns).set(values).where(eq(campaigns.id, id)).returning({ id: campaigns.id });
      if (!updated.length) return fail("Campaign not found");
    } else {
      await db.insert(campaigns).values(values);
    }
    revalidate();
    return ok(id ? `Saved "${values.name}"` : `Created "${values.name}"`);
  } catch (err) {
    return toFailure(err);
  }
}

export async function toggleCampaign(_prev: ActionResult | null, fd: FormData): Promise<ActionResult> {
  const id = idOf(fd);
  if (!id) return fail("Missing campaign");
  const active = fd.get("active") === "true";
  try {
    await db.update(campaigns).set({ active }).where(eq(campaigns.id, id));
    revalidate();
    return ok(active ? "Activated" : "Paused");
  } catch (err) {
    return toFailure(err);
  }
}

export async function runCampaignDiscovery(_prev: ActionResult | null, fd: FormData): Promise<ActionResult> {
  const id = idOf(fd);
  if (!id) return fail("Missing campaign");
  try {
    const r = await runJob("discover", "manual", { campaignId: id });
    revalidate();
    revalidatePath("/jobs");
    if (r.status === "skipped") return fail(r.message ?? "Skipped");
    if (r.status === "error") return fail(r.message?.split("\n")[0] ?? "Discovery failed");
    return ok(`Discovery ${r.status}: ${r.succeeded} new of ${r.processed} found${r.message ? ` · ${r.message}` : ""}`);
  } catch (err) {
    return toFailure(err);
  }
}

export async function deleteCampaign(_prev: ActionResult | null, fd: FormData): Promise<ActionResult> {
  const id = idOf(fd);
  if (!id) return fail("Missing campaign");
  try {
    await db.delete(campaigns).where(eq(campaigns.id, id));
    revalidate();
    return ok("Campaign deleted; its leads were kept");
  } catch (err) {
    return toFailure(err);
  }
}

export async function generateCampaigns(): Promise<ActionResult> {
  try {
    const r = await suggestCampaigns((await getSetting("discovery")).ideasPerBatch);
    revalidate();
    return r.created ? ok(r.message) : fail(r.message);
  } catch (err) {
    return toFailure(err);
  }
}
