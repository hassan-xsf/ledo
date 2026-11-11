import { and, eq, inArray, isNull, lte, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { socialLeads, socialMessages, type SocialLead } from "@/db/schema";
import type { Settings } from "@/lib/settings";
import type { SocialChannel } from "@/lib/types";
import { renderSocial } from "./draft";
import { transitionSocial } from "./leads";
import { channelTarget } from "./links";

/** Manual sending, shared by the /social queue and the extension. */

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
    actor: user,
  });
  await transitionSocial(lead, "contacted", {
    message: `${kind === "initial" ? "Message" : "Follow-up"} sent on ${channel} by ${user}${followUpAt ? `; follow-up due ${followUpAt.toISOString().slice(0, 10)}` : ""}`,
    actor: user,
    patch: {
      ...(kind === "initial" ? { contactedAt: new Date(), contactedBy: user, channel } : {}),
      followUps,
      followUpAt,
      claimedBy: null,
      claimedAt: null,
    },
  });
}
