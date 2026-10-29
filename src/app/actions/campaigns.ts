"use server";

import { eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { db } from "@/db";
import { campaigns } from "@/db/schema";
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
  const parsed = campaignSchema.safeParse({
    id: fd.get("id") || undefined,
    name: fd.get("name") ?? "",
    niche: fd.get("niche") ?? "",
    location: fd.get("location") ?? "",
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
