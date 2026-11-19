import { and, eq, inArray, isNull, lte, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { socialLeads, socialMessages, type SocialLead } from "@/db/schema";
import { renderTemplate, type Settings } from "@/lib/settings";
import type { SocialChannel } from "@/lib/types";
import { renderSocial, socialVars } from "./draft";
import { transitionSocial } from "./leads";
import { channelTarget } from "./links";

/** Manual sending, shared by the /social queue and the extension. */

/** A lead that opened the demo after our message and is owed the one follow-up. */
export const viewFollowUpDue = (lead: Pick<SocialLead, "status" | "viewFollowUp">) => lead.status === "contacted" && lead.viewFollowUp === "due";

/** The follow-up draft for a lead that opened the demo (settings.followUpTemplate.social). */
export function viewFollowUpDraft(lead: SocialLead, settings: Pick<Settings, "sender" | "followUpTemplate">): string {
  return renderTemplate(settings.followUpTemplate.social, socialVars(lead, settings)).trim();
}

/** Null when `user` may work the lead, otherwise who holds it. */
export function heldBy(lead: SocialLead, user: string, claimMinutes: number): string | null {
  if (!lead.claimedBy || lead.claimedBy === user || !lead.claimedAt) return null;
  return Date.now() - lead.claimedAt.getTime() > claimMinutes * 60_000 ? null : lead.claimedBy;
}

/** Claim a queued lead so two people never message the same seller. True when `user` now holds it. */
export async function claimSocial(id: number, user: string, claimMinutes: number): Promise<boolean> {
  const [row] = await db
    .update(socialLeads)
    .set({ claimedBy: user, claimedAt: new Date() })
    .where(
      and(
        eq(socialLeads.id, id),
        inArray(socialLeads.status, ["ready", "contacted"]),
        or(
          isNull(socialLeads.claimedBy),
          eq(socialLeads.claimedBy, user),
          lte(socialLeads.claimedAt, sql`now() - make_interval(mins => ${claimMinutes})`),
        ),
      ),
    )
    .returning({ id: socialLeads.id });
  return !!row;
}

/** Log a message a person sent by hand and move the lead to contacted. Throws a readable error when it can't. */
export async function recordSocialSent(lead: SocialLead, user: string, body: string, settings: Settings, channelOverride?: SocialChannel) {
  if (lead.status !== "ready" && lead.status !== "contacted") throw new Error("This lead is no longer in the queue");
  const holder = heldBy(lead, user, settings.social.claimMinutes);
  if (holder) throw new Error(`${holder} is already messaging this seller`);
  if (!body.trim()) throw new Error("The message is empty");

  const kind = lead.status === "ready" ? "initial" : "follow_up";
  const channel = channelOverride ?? ((lead.channel ?? "instagram") as SocialChannel);
  const viewed = viewFollowUpDue(lead);
  const draft = kind === "initial" ? (lead.draft ?? "") : viewed ? viewFollowUpDraft(lead, settings) : renderSocial(lead, channel, "follow_up", settings).body;
  const followUps = kind === "follow_up" ? lead.followUps + 1 : 0;
  // After the demo-view follow-up there's no timed one: they've seen it.
  const followUpAt = !viewed && followUps < settings.social.maxFollowUps ? new Date(Date.now() + settings.social.followUpDays * 86_400_000) : null;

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
    actor: user,
  });
  await transitionSocial(lead, "contacted", {
    message: `${kind === "initial" ? "Message" : viewed ? "Demo-view follow-up" : "Follow-up"} sent on ${channel} by ${user}${followUpAt ? `; follow-up due ${followUpAt.toISOString().slice(0, 10)}` : ""}`,
    actor: user,
    data: viewed ? { viewFollowUp: true } : undefined,
    patch: {
      ...(viewed ? { viewFollowUp: "sent" as const } : {}),
      ...(kind === "initial" ? { contactedAt: new Date(), contactedBy: user, channel } : {}),
      followUps,
      followUpAt,
      claimedBy: null,
      claimedAt: null,
    },
  });
}
