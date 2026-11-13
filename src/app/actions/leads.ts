"use server";

import { and, desc, eq, inArray } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { db } from "@/db";
import { leadEvents, leads, suppressions, type Lead } from "@/db/schema";
import { importLeads } from "@/lib/discovery";
import { logEvent, transitionLead } from "@/lib/pipeline/leads";
import { runJob } from "@/lib/pipeline/run-job";
import type { JobName, LeadStatus, PipelineStage } from "@/lib/types";
import { fail, ok, toFailure, type ActionResult } from "./result";

function revalidateLeads(id?: number) {
  revalidatePath("/leads");
  revalidatePath("/");
  if (id) revalidatePath(`/leads/${id}`);
}

function parseIds(fd: FormData): number[] {
  return [
    ...new Set(
      fd
        .getAll("ids")
        .flatMap((v) => String(v).split(","))
        .map((v) => Number.parseInt(v, 10))
        .filter((n) => Number.isInteger(n) && n > 0),
    ),
  ];
}

/** The status a failed lead returns to so the stage that failed picks it up again. */
const RETRY_STATUS: Record<PipelineStage, LeadStatus> = {
  discovery: "discovered",
  scrape: "discovered",
  build: "qualified",
  outreach: "demo_ready",
  manual: "discovered",
};

/** Where a paused lead resumes: the status it was paused from, or a best guess from its fields. */
async function resumeStatus(lead: Lead): Promise<LeadStatus> {
  const [ev] = await db
    .select({ fromStatus: leadEvents.fromStatus })
    .from(leadEvents)
    .where(and(eq(leadEvents.leadId, lead.id), eq(leadEvents.toStatus, "paused")))
    .orderBy(desc(leadEvents.createdAt))
    .limit(1);
  if (ev?.fromStatus && ev.fromStatus !== "paused") return ev.fromStatus;
  if (lead.contactedAt) return "contacted";
  if (lead.demoUrl) return "demo_ready";
  if (lead.builderJobId) return "building";
  if (lead.scrapedAt) return "qualified";
  return "discovered";
}

async function retryLead(lead: Lead) {
  if (lead.status === "failed") {
    const to = RETRY_STATUS[lead.failedStage ?? "manual"];
    await transitionLead(lead, to, { stage: "manual", message: `Retry requested; back to ${to}` });
  } else {
    // Not failed: just clear the backoff so the next job run picks it up.
    await db
      .update(leads)
      .set({ attempts: 0, nextAttemptAt: null, lockedAt: null, lastError: null })
      .where(eq(leads.id, lead.id));
    await logEvent(lead.id, "manual", "retry", "Retry requested; backoff cleared");
  }
}

const BULK_ACTIONS = ["retry", "pause", "resume", "replied", "won", "lost", "delete"] as const;
type BulkAction = (typeof BULK_ACTIONS)[number];

async function applyToLead(action: Exclude<BulkAction, "delete">, lead: Lead): Promise<boolean> {
  switch (action) {
    case "retry":
      await retryLead(lead);
      return true;
    case "pause":
      if (lead.status === "paused") return false;
      await transitionLead(lead, "paused", { stage: "manual", message: "Paused from dashboard" });
      return true;
    case "resume": {
      if (lead.status !== "paused") return false;
      const to = await resumeStatus(lead);
      await transitionLead(lead, to, { stage: "manual", message: `Resumed; back to ${to}` });
      return true;
    }
    case "replied":
    case "won":
    case "lost":
      if (lead.status === action) return false;
      await transitionLead(lead, action, { stage: "manual", message: `Marked ${action} from dashboard` });
      return true;
  }
}

export async function bulkLeadAction(_prev: ActionResult | null, fd: FormData): Promise<ActionResult> {
  const action = String(fd.get("action") ?? "") as BulkAction;
  if (!BULK_ACTIONS.includes(action)) return fail("Unknown action");
  const ids = parseIds(fd);
  if (ids.length === 0) return fail("Select at least one lead");
  try {
    if (action === "delete") {
      const deleted = await db.delete(leads).where(inArray(leads.id, ids)).returning({ id: leads.id });
      revalidateLeads();
      return ok(`Deleted ${deleted.length} lead${deleted.length === 1 ? "" : "s"}`);
    }
    const rows = await db.select().from(leads).where(inArray(leads.id, ids));
    let changed = 0;
    for (const lead of rows) if (await applyToLead(action, lead)) changed++;
    revalidateLeads();
    const skipped = rows.length - changed;
    return ok(`${changed} lead${changed === 1 ? "" : "s"} updated${skipped ? `, ${skipped} unchanged` : ""}`);
  } catch (err) {
    return toFailure(err);
  }
}

/** Single-lead status actions from the detail page. */
export async function leadStatusAction(_prev: ActionResult | null, fd: FormData): Promise<ActionResult> {
  const id = Number(fd.get("leadId"));
  const action = String(fd.get("action") ?? "") as BulkAction;
  if (!Number.isInteger(id) || id <= 0) return fail("Missing lead");
  if (!BULK_ACTIONS.includes(action)) return fail("Unknown action");
  try {
    if (action === "delete") {
      await db.delete(leads).where(eq(leads.id, id));
      revalidateLeads();
    } else {
      const [lead] = await db.select().from(leads).where(eq(leads.id, id));
      if (!lead) return fail("Lead not found");
      const changed = await applyToLead(action, lead);
      revalidateLeads(id);
      return changed ? ok("Updated") : ok("Nothing to change");
    }
  } catch (err) {
    return toFailure(err);
  }
  redirect("/leads");
}

const STAGE_JOBS: JobName[] = ["scrape", "build", "build-poll", "outreach"];

/** Run one pipeline job for just this lead. */
export async function runLeadJob(_prev: ActionResult | null, fd: FormData): Promise<ActionResult> {
  const id = Number(fd.get("leadId"));
  const job = String(fd.get("job") ?? "") as JobName;
  if (!Number.isInteger(id) || id <= 0) return fail("Missing lead");
  if (!STAGE_JOBS.includes(job)) return fail("Unknown job");
  try {
    const r = await runJob(job, "manual", { leadId: id });
    revalidateLeads(id);
    revalidatePath("/jobs");
    if (r.status === "skipped") return fail(r.message ?? "Skipped");
    if (r.processed === 0) {
      return fail(`Nothing processed. The ${job} job only picks up leads in its input status.`);
    }
    // Processed but neither sent nor failed: the job said why (e.g. daily email cap).
    if (r.succeeded === 0 && r.failed === 0 && r.message) return fail(r.message);
    const summary = `${job}: ${r.status} (${r.succeeded}/${r.processed} ok)`;
    return r.status === "error" ? fail(`${summary}${r.message ? ` - ${r.message.split("\n")[0]}` : ""}`) : ok(summary);
  } catch (err) {
    return toFailure(err);
  }
}

export async function saveLeadNotes(_prev: ActionResult | null, fd: FormData): Promise<ActionResult> {
  const id = Number(fd.get("leadId"));
  const notes = String(fd.get("notes") ?? "").slice(0, 10_000);
  if (!Number.isInteger(id) || id <= 0) return fail("Missing lead");
  try {
    await db.update(leads).set({ notes: notes.trim() || null }).where(eq(leads.id, id));
    revalidatePath(`/leads/${id}`);
    return ok("Notes saved");
  } catch (err) {
    return toFailure(err);
  }
}

/** Put the lead's domain (and primary email) on the suppression list and mark it suppressed. */
export async function suppressLead(_prev: ActionResult | null, fd: FormData): Promise<ActionResult> {
  const id = Number(fd.get("leadId"));
  if (!Number.isInteger(id) || id <= 0) return fail("Missing lead");
  try {
    const [lead] = await db.select().from(leads).where(eq(leads.id, id));
    if (!lead) return fail("Lead not found");
    const values = [lead.domain, lead.primaryEmail].filter((v): v is string => !!v).map((v) => v.toLowerCase().trim());
    await db
      .insert(suppressions)
      .values(values.map((value) => ({ value, reason: `Suppressed from lead #${lead.id}` })))
      .onConflictDoNothing();
    if (lead.status !== "suppressed") {
      await transitionLead(lead, "suppressed", { stage: "manual", message: `Added ${values.join(", ")} to suppression list` });
    }
    revalidateLeads(id);
    revalidatePath("/settings");
    return ok(`Suppressed ${values.join(", ")}`);
  } catch (err) {
    return toFailure(err);
  }
}

// ── CSV import ───────────────────────────────────────────────────────────────

/** Minimal RFC 4180 parser: quoted fields, escaped quotes, CRLF. */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") {
      row.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else field += c;
  }
  if (field !== "" || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.some((v) => v.trim() !== ""));
}

const HEADER_ALIASES: Record<string, "businessName" | "websiteUrl" | "phone" | "address" | "niche"> = {
  business_name: "businessName",
  businessname: "businessName",
  business: "businessName",
  name: "businessName",
  company: "businessName",
  title: "businessName",
  website: "websiteUrl",
  website_url: "websiteUrl",
  websiteurl: "websiteUrl",
  url: "websiteUrl",
  site: "websiteUrl",
  domain: "websiteUrl",
  phone: "phone",
  phone_number: "phone",
  telephone: "phone",
  address: "address",
  location: "address",
  niche: "niche",
  category: "niche",
  industry: "niche",
};

const importRow = z.object({
  businessName: z.string().trim().min(1).max(300),
  websiteUrl: z.string().trim().min(3).max(2000),
  phone: z.string().trim().max(100).optional(),
  address: z.string().trim().max(500).optional(),
  niche: z.string().trim().max(200).optional(),
});

export async function importLeadsCsv(_prev: ActionResult | null, fd: FormData): Promise<ActionResult> {
  const file = fd.get("file");
  const pasted = String(fd.get("csv") ?? "");
  const campaignRaw = Number.parseInt(String(fd.get("campaignId") ?? ""), 10);
  const campaignId = Number.isInteger(campaignRaw) && campaignRaw > 0 ? campaignRaw : undefined;
  let text = pasted;
  if (file instanceof File && file.size > 0) {
    if (file.size > 5 * 1024 * 1024) return fail("CSV must be under 5 MB");
    text = await file.text();
  }
  text = text.replace(/^﻿/, "");
  if (!text.trim()) return fail("Choose a CSV file or paste rows");

  const table = parseCsv(text);
  if (table.length < 2) return fail("CSV needs a header row and at least one data row");
  const headers = table[0].map((h) => HEADER_ALIASES[h.trim().toLowerCase().replace(/[\s-]+/g, "_")]);
  if (!headers.includes("businessName") || !headers.includes("websiteUrl")) {
    return fail("Header must include a name column (business_name/name) and a website column (website/url)");
  }

  const rows: z.infer<typeof importRow>[] = [];
  let invalid = 0;
  for (const cells of table.slice(1, 10_001)) {
    const rec: Record<string, string> = {};
    headers.forEach((key, i) => {
      const v = cells[i]?.trim();
      if (key && v && !rec[key]) rec[key] = v;
    });
    const parsed = importRow.safeParse(rec);
    if (parsed.success) rows.push(parsed.data);
    else invalid++;
  }
  if (rows.length === 0) return fail(`No valid rows (${invalid} invalid)`);

  try {
    const res = await importLeads(rows.map((r) => ({ ...r, campaignId })));
    revalidateLeads();
    revalidatePath("/campaigns");
    return ok(
      `Imported ${res.inserted} lead${res.inserted === 1 ? "" : "s"}, ${res.skipped} skipped as duplicates${invalid ? `, ${invalid} invalid rows ignored` : ""}`,
    );
  } catch (err) {
    return toFailure(err);
  }
}
