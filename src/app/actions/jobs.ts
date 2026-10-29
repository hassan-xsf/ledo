"use server";

import { revalidatePath } from "next/cache";
import { runJob } from "@/lib/pipeline/run-job";
import { getSetting, saveSetting } from "@/lib/settings";
import { JOB_NAMES, type JobName } from "@/lib/types";
import { fail, ok, toFailure, type ActionResult } from "./result";

function jobOf(fd: FormData): JobName | null {
  const job = String(fd.get("job") ?? "");
  return (JOB_NAMES as readonly string[]).includes(job) ? (job as JobName) : null;
}

export async function runJobNow(_prev: ActionResult | null, fd: FormData): Promise<ActionResult> {
  const job = jobOf(fd);
  if (!job) return fail("Unknown job");
  try {
    const r = await runJob(job, "manual");
    revalidatePath("/jobs");
    revalidatePath("/");
    revalidatePath("/leads");
    if (r.status === "skipped") return fail(r.message ?? "Skipped");
    const summary = `${r.status}: ${r.processed} processed, ${r.succeeded} ok, ${r.failed} failed`;
    if (r.status === "error") return fail(`${summary}${r.message ? ` - ${r.message.split("\n")[0]}` : ""}`);
    return ok(r.message ? `${summary} · ${r.message}` : summary);
  } catch (err) {
    return toFailure(err);
  }
}

export async function setJobEnabled(_prev: ActionResult | null, fd: FormData): Promise<ActionResult> {
  const job = jobOf(fd);
  if (!job) return fail("Unknown job");
  const enabled = fd.get("enabled") === "true";
  try {
    const current = await getSetting("jobsEnabled");
    await saveSetting("jobsEnabled", { ...current, [job]: enabled });
    revalidatePath("/jobs");
    revalidatePath("/");
    return ok(enabled ? "Enabled" : "Disabled");
  } catch (err) {
    return toFailure(err);
  }
}
