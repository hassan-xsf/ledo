import "@/lib/load-env";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { socialLeads } from "@/db/schema";
import { getSettings } from "@/lib/settings";
import { aiDraft, renderSocial } from "@/lib/social/draft";
import { chooseChannel } from "@/lib/social/signals";
import { aiAvailable } from "@/providers/ai";

/** Rewrite unsent Facebook drafts in the comment style. Dry run unless --apply. */
const apply = process.argv.includes("--apply");
const settings = await getSettings();
const rows = await db.select().from(socialLeads).where(and(eq(socialLeads.platform, "facebook"), eq(socialLeads.status, "ready"), process.argv.includes("--templates") ? eq(socialLeads.draftBy, "template") : undefined));
console.log(`${rows.length} unsent Facebook drafts${apply ? "" : " (dry run)"}`);
let done = 0;
for (const l of rows) {
  const channel = l.channel ?? chooseChannel(l);
  const ai = settings.ai.personalizeMessages && aiAvailable() ? await aiDraft(l, channel, settings) : null;
  const draft = ai ?? renderSocial(l, channel, "initial", settings).body;
  if (!apply) {
    console.log(`\n--- ${l.id} @${l.handle} (${ai ? "AI" : "template"})\n${draft}`);
    if (++done >= 3) break;
    continue;
  }
  if (!ai) { console.log(`skip ${l.id}: AI failed`); continue; } // keep retrying later rather than saving the generic line
  await db.update(socialLeads).set({ draft, draftBy: ai ? "ai" : "template" }).where(and(eq(socialLeads.id, l.id), eq(socialLeads.status, "ready")));
  console.log(`${++done}/${rows.length} ${l.id} @${l.handle} ${ai ? "AI" : "template"}`);
}
process.exit(0);
