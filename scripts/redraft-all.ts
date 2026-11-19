import "@/lib/load-env";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { db } from "@/db";
import { leads, outreachMessages, socialLeads } from "@/db/schema";
import { getSettings } from "@/lib/settings";
import { draftOutreach } from "@/lib/outreach/ai-copy";
import { aiDraft, renderSocial } from "@/lib/social/draft";
import { chooseChannel } from "@/lib/social/signals";
import { aiAvailable } from "@/providers/ai";

/** One-off: rewrite every unsent social draft and queued first email with the current copy. Dry run unless --apply. */
const apply = process.argv.includes("--apply");
const only = process.argv.find((a) => a === "--social" || a === "--email");
const settings = await getSettings();
const useAi = settings.ai.personalizeMessages && aiAvailable();
const stats = { social: 0, email: 0, template: 0, failed: 0 };

async function pool<T>(items: T[], n: number, fn: (x: T) => Promise<void>) {
  let i = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) await fn(items[i++]).catch((e) => { stats.failed++; console.log("err", String(e).slice(0, 120)); }); }));
}

if (only !== "--email") {
  const rows = await db.select().from(socialLeads).where(eq(socialLeads.status, "ready"));
  console.log(`${rows.length} ready social drafts`);
  await pool(apply ? rows : rows.slice(0, 3), 4, async (l) => {
    const channel = l.channel ?? chooseChannel(l);
    const ai = useAi && channel !== "email" ? await aiDraft(l, channel, settings) : null;
    const draft = ai ?? renderSocial(l, channel, "initial", settings).body;
    if (!ai) stats.template++;
    if (!apply) return void console.log(`\n--- ${l.platform} @${l.handle} (${ai ? "AI" : "template"})\n${draft}`);
    await db.update(socialLeads).set({ draft, draftBy: ai ? "ai" : "template" }).where(and(eq(socialLeads.id, l.id), eq(socialLeads.status, "ready")));
    if (++stats.social % 50 === 0) console.log("social", stats);
  });
}

if (only !== "--social") {
  // Initial emails only: view follow-ups (send_after set) already use the new copy.
  const rows = await db.select().from(outreachMessages)
    .where(and(eq(outreachMessages.channel, "email"), eq(outreachMessages.status, "queued"), isNull(outreachMessages.sendAfter)));
  const byId = new Map((rows.length ? await db.select().from(leads).where(inArray(leads.id, [...new Set(rows.map((r) => r.leadId))])) : []).map((l) => [l.id, l]));
  console.log(`${rows.length} queued emails`);
  await pool(apply ? rows : rows.slice(0, 2), 4, async (m) => {
    const lead = byId.get(m.leadId);
    if (!lead) return;
    const { email } = await draftOutreach(lead, settings);
    if (email.generatedBy === "template") stats.template++;
    if (!apply) return void console.log(`\n--- email ${lead.domain} (${email.generatedBy})\n${email.subject}\n${email.body}`);
    await db.update(outreachMessages).set({ subject: email.subject, body: email.body, generatedBy: email.generatedBy })
      .where(and(eq(outreachMessages.id, m.id), eq(outreachMessages.status, "queued")));
    if (++stats.email % 50 === 0) console.log("email", stats);
  });
}
console.log("done", stats);
process.exit(0);
