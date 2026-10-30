"use server";

import { and, eq, inArray, isNull, lte, or, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { db } from "@/db";
import { socialLeads, socialMessages, type SocialLead } from "@/db/schema";
import { currentUser } from "@/lib/current-user";
import { env } from "@/lib/env";
import { sendEmail } from "@/lib/outreach/email";
import { getSettings } from "@/lib/settings";
import { renderSocial } from "@/lib/social/draft";
import { insertSeeds, normalizeHandle, transitionSocial } from "@/lib/social/leads";
import { channelTarget } from "@/lib/social/links";
import { REPLY_CATEGORIES, SKIP_REASONS, type ReplyCategory, type SkipReason, type SocialChannel } from "@/lib/types";
import { notify } from "@/providers/hnotis";
import { fail, ok, toFailure, type ActionResult } from "./result";

const idOf = (fd: FormData) => Number(fd.get("id"));

function refresh() {
  revalidatePath("/social");
}

async function loadLead(id: number): Promise<SocialLead | undefined> {
  if (!Number.isInteger(id) || id <= 0) return undefined;
  const [lead] = await db.select().from(socialLeads).where(eq(socialLeads.id, id)).limit(1);
  return lead;
}

/** Null when `user` may work the lead, otherwise who holds it. */
function heldBy(lead: SocialLead, user: string, claimMinutes: number): string | null {
  if (!lead.claimedBy || lead.claimedBy === user || !lead.claimedAt) return null;
  return Date.now() - lead.claimedAt.getTime() > claimMinutes * 60_000 ? null : lead.claimedBy;
}

/** Opening/editing a row claims it so two people never message the same seller. */
export async function claimSocialLead(id: number): Promise<ActionResult> {
  try {
    const [{ name }, { social }] = await Promise.all([currentUser(), getSettings()]);
    const [row] = await db
      .update(socialLeads)
      .set({ claimedBy: name, claimedAt: new Date() })
      .where(
        and(
          eq(socialLeads.id, id),
          inArray(socialLeads.status, ["ready", "contacted"]),
          or(
            isNull(socialLeads.claimedBy),
            eq(socialLeads.claimedBy, name),
            lte(socialLeads.claimedAt, sql`now() - make_interval(mins => ${social.claimMinutes})`),
          ),
        ),
      )
      .returning({ id: socialLeads.id });
    if (row) return ok();
    const lead = await loadLead(id);
    return fail(lead?.claimedBy && lead.claimedBy !== name ? `${lead.claimedBy} is already messaging this seller` : "This lead is no longer in the queue");
  } catch (err) {
    return toFailure(err);
  }
}

export async function markSocialSent(_prev: ActionResult | null, fd: FormData): Promise<ActionResult> {
  try {
    const [{ name }, settings] = await Promise.all([currentUser(), getSettings()]);
    const lead = await loadLead(idOf(fd));
    if (!lead || (lead.status !== "ready" && lead.status !== "contacted")) return fail("This lead is no longer in the queue");
    const holder = heldBy(lead, name, settings.social.claimMinutes);
    if (holder) return fail(`${holder} is already messaging this seller`);
    const body = String(fd.get("body") ?? "").replace(/\r\n/g, "\n").trim();
    if (!body) return fail("The message is empty");

    const kind = lead.status === "ready" ? "initial" : "follow_up";
    const channel = (lead.channel ?? "instagram") as SocialChannel;
    const draft = kind === "initial" ? (lead.draft ?? "") : renderSocial(lead, channel, "follow_up", settings).body;
    const followUps = kind === "follow_up" ? lead.followUps + 1 : 0;
    const followUpAt = followUps < settings.social.maxFollowUps ? new Date(Date.now() + settings.social.followUpDays * 86_400_000) : null;

    await db.insert(socialMessages).values({
      leadId: lead.id,
      direction: "out",
      kind,
      channel,
      target: channelTarget(channel, lead),
      body,
      draft,
      edited: body !== draft.trim(),
      generatedBy: kind === "initial" ? lead.draftBy : "template",
      actor: name,
    });
    await transitionSocial(lead, "contacted", {
      message: `${kind === "initial" ? "Message" : "Follow-up"} sent on ${channel} by ${name}${followUpAt ? `; follow-up due ${followUpAt.toISOString().slice(0, 10)}` : ""}`,
      actor: name,
      patch: {
        ...(kind === "initial" ? { contactedAt: new Date(), contactedBy: name } : {}),
        followUps,
        followUpAt,
        claimedBy: null,
        claimedAt: null,
      },
    });
    refresh();
    return ok(`Marked sent to @${lead.handle}`);
  } catch (err) {
    return toFailure(err);
  }
}

export async function skipSocialLead(_prev: ActionResult | null, fd: FormData): Promise<ActionResult> {
  try {
    const { name } = await currentUser();
    const lead = await loadLead(idOf(fd));
    if (!lead) return fail("Lead not found");
    const reason = String(fd.get("reason") ?? "") as SkipReason;
    if (!SKIP_REASONS.includes(reason)) return fail("Pick a reason");
    const note = String(fd.get("note") ?? "").trim().slice(0, 300) || null;
    await transitionSocial(lead, "skipped", {
      message: `Skipped by ${name}: ${reason.replace(/_/g, " ")}${note ? ` (${note})` : ""}`,
      actor: name,
      patch: { skipReason: reason, skipNote: note, claimedBy: null, claimedAt: null, followUpAt: null },
    });
    refresh();
    return ok(`Skipped @${lead.handle}`);
  } catch (err) {
    return toFailure(err);
  }
}

const LOST_REPLIES: ReplyCategory[] = ["not_interested", "has_website"];

export async function logSocialReply(_prev: ActionResult | null, fd: FormData): Promise<ActionResult> {
  try {
    const { name } = await currentUser();
    const lead = await loadLead(idOf(fd));
    if (!lead) return fail("Lead not found");
    const category = String(fd.get("category") ?? "") as ReplyCategory;
    if (!REPLY_CATEGORIES.includes(category)) return fail("Pick a category");
    const text = String(fd.get("text") ?? "").trim().slice(0, 4000);
    const channel = (lead.channel ?? "instagram") as SocialChannel;
    await db.insert(socialMessages).values({
      leadId: lead.id,
      direction: "in",
      kind: "reply",
      channel,
      target: channelTarget(channel, lead),
      body: text || "(reply not pasted)",
      replyCategory: category,
      actor: name,
    });
    const lost = LOST_REPLIES.includes(category);
    await transitionSocial(lead, lost ? "lost" : "replied", {
      message: `Reply logged by ${name}: ${category.replace(/_/g, " ")}`,
      actor: name,
      patch: { repliedAt: new Date(), replyCategory: category, followUpAt: null, claimedBy: null, claimedAt: null },
    });
    if (category === "interested") {
      await notify(`Interested: @${lead.handle}`, `${text.slice(0, 200) || "Replied interested"}\n${lead.demoUrl ?? ""}\nLogged by ${name}`);
    }
    refresh();
    return ok(category === "interested" ? "Logged. Hassan has been pinged" : "Reply logged");
  } catch (err) {
    return toFailure(err);
  }
}

/** Fallback when the DM can't be sent but the account shows a business email. */
export async function emailSocialLead(_prev: ActionResult | null, fd: FormData): Promise<ActionResult> {
  try {
    const [{ name }, settings] = await Promise.all([currentUser(), getSettings()]);
    const lead = await loadLead(idOf(fd));
    if (!lead?.businessEmail) return fail("No business email on this account");
    if (lead.status !== "ready" && lead.status !== "contacted") return fail("This lead is no longer in the queue");
    const holder = heldBy(lead, name, settings.social.claimMinutes);
    if (holder) return fail(`${holder} is already messaging this seller`);
    const { subject, body } = renderSocial(lead, "email", lead.status === "ready" ? "initial" : "follow_up", settings);
    await sendEmail({ to: lead.businessEmail, subject, text: body, replyTo: settings.sender.email });
    const followUpAt = settings.social.maxFollowUps > 0 ? new Date(Date.now() + settings.social.followUpDays * 86_400_000) : null;
    await db.insert(socialMessages).values({
      leadId: lead.id,
      direction: "out",
      kind: lead.status === "ready" ? "initial" : "follow_up",
      channel: "email",
      target: lead.businessEmail,
      body: `${subject}\n\n${body}`,
      generatedBy: "template",
      dryRun: env.OUTREACH_DRY_RUN,
      actor: name,
    });
    await transitionSocial(lead, "contacted", {
      message: `Emailed ${lead.businessEmail} by ${name}${env.OUTREACH_DRY_RUN ? " (dry run)" : ""}`,
      actor: name,
      patch: { channel: "email", contactedAt: lead.contactedAt ?? new Date(), contactedBy: lead.contactedBy ?? name, followUpAt, claimedBy: null, claimedAt: null },
    });
    refresh();
    return ok(env.OUTREACH_DRY_RUN ? "Dry run: email logged, not sent" : `Emailed ${lead.businessEmail}`);
  } catch (err) {
    return toFailure(err);
  }
}

export async function setSocialOutcome(_prev: ActionResult | null, fd: FormData): Promise<ActionResult> {
  try {
    const { name } = await currentUser();
    const lead = await loadLead(idOf(fd));
    const outcome = String(fd.get("outcome"));
    if (!lead) return fail("Lead not found");
    if (outcome !== "won" && outcome !== "lost") return fail("Unknown outcome");
    await transitionSocial(lead, outcome, { message: `Marked ${outcome} by ${name}`, actor: name });
    refresh();
    return ok(outcome === "won" ? "Nice one" : "Marked lost");
  } catch (err) {
    return toFailure(err);
  }
}

/** Send a rejected/skipped/failed lead back through qualification (e.g. after loosening settings). */
export async function requalifySocialLead(_prev: ActionResult | null, fd: FormData): Promise<ActionResult> {
  try {
    const { name } = await currentUser();
    const lead = await loadLead(idOf(fd));
    if (!lead) return fail("Lead not found");
    const to = lead.enrichedAt ? "enriched" : "found";
    await transitionSocial(lead, to, {
      message: `Sent back to ${to === "enriched" ? "qualification" : "enrichment"} by ${name}`,
      actor: name,
      patch: { rejectReason: null, skipReason: null, skipNote: null },
    });
    refresh();
    return ok(`@${lead.handle} re-queued`);
  } catch (err) {
    return toFailure(err);
  }
}

/** Paste handles or profile URLs; they enter the pipeline as found. */
export async function addSocialAccounts(_prev: ActionResult | null, fd: FormData): Promise<ActionResult> {
  try {
    const { name } = await currentUser();
    const platform = fd.get("platform") === "facebook" ? "facebook" : "instagram";
    const sourceId = Number(fd.get("sourceId")) || null;
    const raw = String(fd.get("handles") ?? "").split(/[\s,;]+/).filter(Boolean);
    const valid = raw.map((h) => normalizeHandle(platform, h)).filter((h): h is string => !!h);
    if (!valid.length) return fail("Nothing valid to add (use @handles or profile links)");
    const inserted = await insertSeeds(valid.map((handle) => ({ platform, handle, sourceId, foundVia: `added by ${name}` })));
    refresh();
    return ok(`Added ${inserted}${valid.length - inserted ? `, ${valid.length - inserted} already known` : ""}${raw.length - valid.length ? `, ${raw.length - valid.length} invalid` : ""}`);
  } catch (err) {
    return toFailure(err);
  }
}
