"use server";

import { eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { db } from "@/db";
import { suppressions } from "@/db/schema";
import { sendTestEmail } from "@/lib/outreach";
import { syncOfferMode } from "@/lib/pipeline/offer-mode";
import { getSetting, saveSetting, BUILDER_THEMES } from "@/lib/settings";
import { fail, ok, toFailure, zodMessage, type ActionResult } from "./result";

const str = (max: number) => z.string().trim().max(max);
const text = (fd: FormData, k: string) => String(fd.get(k) ?? "");

const senderSchema = z.object({
  name: str(120).min(1, "Required"),
  company: str(120),
  email: z.email("Must be an email address"),
  whatsapp: str(60),
  website: str(300),
  phone: str(60),
});

export async function saveSenderSettings(_prev: ActionResult | null, fd: FormData): Promise<ActionResult> {
  const parsed = senderSchema.safeParse({
    name: text(fd, "name"),
    company: text(fd, "company"),
    email: text(fd, "email").trim(),
    whatsapp: text(fd, "whatsapp"),
    website: text(fd, "website"),
    phone: text(fd, "phone"),
  });
  if (!parsed.success) return fail(zodMessage(parsed.error));
  try {
    await saveSetting("sender", parsed.data);
    revalidatePath("/settings");
    return ok("Sender profile saved");
  } catch (err) {
    return toFailure(err);
  }
}

const templateSchema = z.object({
  key: z.enum(["emailTemplate", "formTemplate", "followUpTemplate"]),
  subject: str(300).min(1, "Subject is required"),
  body: z.string().max(10_000).refine((v) => v.trim().length > 0, "Body is required"),
});

export async function saveTemplate(_prev: ActionResult | null, fd: FormData): Promise<ActionResult> {
  const parsed = templateSchema.safeParse({
    key: text(fd, "key"),
    subject: text(fd, "subject"),
    body: text(fd, "body").replace(/\r\n/g, "\n"),
  });
  if (!parsed.success) return fail(zodMessage(parsed.error));
  const { key, subject, body } = parsed.data;
  if (!body.includes("{{demoUrl}}")) return fail("Body must include {{demoUrl}} so the lead can see their demo");
  try {
    // followUpTemplate keeps its social draft.
    await saveSetting(key, key === "followUpTemplate" ? { ...(await getSetting(key)), subject, body } : { subject, body });
    revalidatePath("/settings");
    return ok(key === "emailTemplate" ? "Email template saved" : key === "formTemplate" ? "Form template saved" : "Follow-up template saved");
  } catch (err) {
    return toFailure(err);
  }
}

const offerSchema = z.object({
  mode: z.enum(["products", "websites"]),
  subject: str(300).min(1, "Subject is required"),
  pitchA: z.string().trim().min(1, "Pitch A is required").max(4000),
  pitchB: z.string().trim().min(1, "Pitch B is required").max(4000),
  comment: z.string().trim().min(1, "Comment is required").max(1000),
  followUp: z.string().trim().min(1, "Follow-up is required").max(4000),
});

export async function saveOffer(_prev: ActionResult | null, fd: FormData): Promise<ActionResult> {
  const t = (k: string) => text(fd, k).replace(/\r\n/g, "\n");
  const parsed = offerSchema.safeParse({ mode: t("mode"), subject: t("subject"), pitchA: t("pitchA"), pitchB: t("pitchB"), comment: t("comment"), followUp: t("followUp") });
  if (!parsed.success) return fail(zodMessage(parsed.error));
  try {
    await saveSetting("offer", parsed.data);
    const moved = await syncOfferMode(parsed.data.mode);
    revalidatePath("/", "layout");
    const what = parsed.data.mode === "products" ? "pitching our products" : "building and pitching demo websites";
    return ok(`Saved: ${what}${moved ? ` (${moved} lead(s) moved)` : ""}`);
  } catch (err) {
    return toFailure(err);
  }
}

const hour = z.coerce.number().int().min(0, "0-24").max(24, "0-24");
const limitsSchema = z
  .object({
    dailyOutreachCap: z.coerce.number().int().min(0).max(10_000),
    dailyEmailCap: z.coerce.number().int().min(0).max(10_000),
    scrapeBatch: z.coerce.number().int().min(1).max(500),
    buildBatch: z.coerce.number().int().min(1).max(500),
    outreachBatch: z.coerce.number().int().min(1).max(500),
    preferForm: z.boolean(),
    autoForm: z.boolean(),
    autoEmail: z.boolean(),
    useEmail: z.boolean(),
    sendWindowStartHour: hour,
    sendWindowEndHour: hour,
    minSiteScore: z.coerce.number().int().min(0).max(100),
  })
  .refine((v) => v.sendWindowEndHour > v.sendWindowStartHour, {
    message: "End hour must be after start hour",
    path: ["sendWindowEndHour"],
  });

export async function saveLimits(_prev: ActionResult | null, fd: FormData): Promise<ActionResult> {
  const parsed = limitsSchema.safeParse({
    dailyOutreachCap: fd.get("dailyOutreachCap"),
    dailyEmailCap: fd.get("dailyEmailCap"),
    scrapeBatch: fd.get("scrapeBatch"),
    buildBatch: fd.get("buildBatch"),
    outreachBatch: fd.get("outreachBatch"),
    preferForm: fd.get("preferForm") === "on",
    autoForm: fd.get("autoForm") === "on",
    autoEmail: fd.get("autoEmail") === "on",
    useEmail: fd.get("useEmail") === "on",
    sendWindowStartHour: fd.get("sendWindowStartHour"),
    sendWindowEndHour: fd.get("sendWindowEndHour"),
    minSiteScore: fd.get("minSiteScore"),
  });
  if (!parsed.success) return fail(zodMessage(parsed.error));
  try {
    await saveSetting("limits", parsed.data);
    revalidatePath("/settings");
    revalidatePath("/outreach");
    return ok("Limits saved");
  } catch (err) {
    return toFailure(err);
  }
}

const aiSchema = z.object({
  personalizeMessages: z.boolean(),
  assistForms: z.boolean(),
  tone: str(300),
  extraInstructions: z.string().max(4000),
});

export async function saveAiSettings(_prev: ActionResult | null, fd: FormData): Promise<ActionResult> {
  const parsed = aiSchema.safeParse({
    personalizeMessages: fd.get("personalizeMessages") === "on",
    assistForms: fd.get("assistForms") === "on",
    tone: text(fd, "tone"),
    extraInstructions: text(fd, "extraInstructions").replace(/\r\n/g, "\n").trim(),
  });
  if (!parsed.success) return fail(zodMessage(parsed.error));
  try {
    await saveSetting("ai", parsed.data);
    revalidatePath("/settings");
    return ok("AI settings saved");
  } catch (err) {
    return toFailure(err);
  }
}

const nicheSchema = z
  .array(
    z.object({
      name: z.string().trim().toLowerCase().min(1, "Niche name is required").max(120),
      theme: z.enum(BUILDER_THEMES),
      website: z.boolean(),
      social: z.boolean(),
    }),
  )
  .min(1, "Add at least one niche");

export async function saveNiches(_prev: ActionResult | null, fd: FormData): Promise<ActionResult> {
  let raw: unknown;
  try {
    raw = JSON.parse(text(fd, "list"));
  } catch {
    return fail("Invalid niche list");
  }
  const parsed = nicheSchema.safeParse(raw);
  if (!parsed.success) return fail(zodMessage(parsed.error));
  const list = parsed.data.filter((n, i, all) => all.findIndex((m) => m.name === n.name) === i);
  try {
    await saveSetting("niches", { list });
    revalidatePath("/settings");
    revalidatePath("/campaigns");
    return ok(`Saved ${list.length} niches`);
  } catch (err) {
    return toFailure(err);
  }
}

export async function saveExtension(_prev: ActionResult | null, fd: FormData): Promise<ActionResult> {
  try {
    const enabled = fd.get("enabled") === "on";
    await saveSetting("extension", { enabled });
    revalidatePath("/settings");
    return ok(enabled ? "Extension enabled" : "Extension turned off for everyone");
  } catch (err) {
    return toFailure(err);
  }
}

/** Accepts an email, a bare domain or a URL; stores lowercase email or domain. */
function normaliseSuppression(raw: string): string | null {
  const v = raw.trim().toLowerCase();
  if (!v) return null;
  if (v.includes("@")) return z.email().safeParse(v).success ? v : null;
  try {
    const host = new URL(/^https?:\/\//.test(v) ? v : `https://${v}`).hostname.replace(/^www\./, "");
    return /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host) ? host : null;
  } catch {
    return null;
  }
}

export async function addSuppressions(_prev: ActionResult | null, fd: FormData): Promise<ActionResult> {
  const reason = text(fd, "reason").trim().slice(0, 300) || null;
  const raw = text(fd, "values").split(/[\s,;]+/).filter(Boolean);
  if (raw.length === 0) return fail("Enter at least one email or domain");
  const valid = [...new Set(raw.map(normaliseSuppression).filter((v): v is string => !!v))];
  const invalid = raw.length - raw.filter((r) => normaliseSuppression(r)).length;
  if (valid.length === 0) return fail("Nothing valid to add (use emails or domains like example.com)");
  try {
    const inserted = await db
      .insert(suppressions)
      .values(valid.map((value) => ({ value, reason })))
      .onConflictDoNothing()
      .returning({ id: suppressions.id });
    revalidatePath("/settings");
    const dupes = valid.length - inserted.length;
    return ok(
      `Added ${inserted.length}${dupes ? `, ${dupes} already listed` : ""}${invalid ? `, ${invalid} invalid ignored` : ""}`,
    );
  } catch (err) {
    return toFailure(err);
  }
}

export async function removeSuppression(_prev: ActionResult | null, fd: FormData): Promise<ActionResult> {
  const id = Number(fd.get("id"));
  if (!Number.isInteger(id) || id <= 0) return fail("Missing entry");
  try {
    await db.delete(suppressions).where(eq(suppressions.id, id));
    revalidatePath("/settings");
    return ok("Removed");
  } catch (err) {
    return toFailure(err);
  }
}

export async function sendTestEmailAction(_prev: ActionResult | null, fd: FormData): Promise<ActionResult> {
  const to = text(fd, "to").trim();
  if (!z.email().safeParse(to).success) return fail("Enter a valid email address");
  try {
    // Always sends for real (ignores OUTREACH_DRY_RUN); never throws.
    const res = await sendTestEmail(to);
    if (!res.ok) return fail(res.error ?? "Send failed");
    return ok(`Test email sent to ${to}${res.messageId ? ` (id ${res.messageId})` : ""}`);
  } catch (err) {
    return toFailure(err);
  }
}
