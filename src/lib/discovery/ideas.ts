import { sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { campaigns, leads } from "@/db/schema";
import { getSetting, nicheNames } from "@/lib/settings";
import { askJson } from "@/providers/ai";

/**
 * Campaigns the AI comes up with, so nobody has to type niches and cities.
 * It sees every campaign so far and how each niche performed, and suggests
 * new niche + city pairs. The discover job calls this when active campaigns
 * run low; the Campaigns page has a button for it too.
 */

const ideasSchema = z.object({
  campaigns: z.array(z.object({ niche: z.string().min(2).max(120), location: z.string().min(2).max(160) })),
});

export const AUTO_CAMPAIGN_LEADS_PER_RUN = 100;

export async function suggestCampaigns(count: number): Promise<{ created: number; message: string }> {
  const [niches, offer] = await Promise.all([getSetting("niches"), getSetting("offer")]);
  const allowed = nicheNames(niches, "website");
  const isAllowed = (n: string) => allowed.includes(n.trim().toLowerCase());
  const existing = await db.select({ niche: campaigns.niche, location: campaigns.location }).from(campaigns);
  const perNiche = await db
    .select({
      niche: leads.niche,
      found: sql<number>`count(*)::int`.mapWith(Number),
      qualified: sql<number>`count(*) filter (where ${leads.status} not in ('discovered', 'disqualified'))::int`.mapWith(Number),
      replied: sql<number>`count(*) filter (where ${leads.status} in ('replied', 'won'))::int`.mapWith(Number),
    })
    .from(leads)
    .groupBy(leads.niche);

  const ideas = await askJson({
    task: "suggest_campaigns",
    system: [
      offer.mode === "products"
        ? "You plan lead searches for a studio selling small owner-run service businesses two tools: fast quote replies with follow-ups, and posting finished jobs to their website and Instagram from WhatsApp. Busy trades that quote a lot of jobs are the best fit."
        : "You plan lead searches for a web studio that sends small local businesses a free redesigned demo of their existing website.",
      "Each search is a Google Maps query: a niche (type of local business) and a city.",
      `Only use these niches, spelled exactly like this: ${allowed.join(", ")}.`,
      "Pick mid-sized and large US cities and suburbs with many small owner-run businesses in these niches. Spread across niches and cities; favour niches that performed well.",
      "Never repeat a niche + city pair that already exists.",
      `Return {"campaigns":[{"niche":string,"location":"City, ST"}]} with exactly ${count} items. niche is lowercase and copied from the list, e.g. "${allowed[0]}".`,
    ].join("\n"),
    user: [
      `Existing searches (${existing.length}):`,
      existing.map((c) => `- ${c.niche} | ${c.location}`).join("\n") || "- none yet",
      "",
      "Results per niche (found / qualified / replied):",
      perNiche.map((n) => `- ${n.niche ?? "unknown"}: ${n.found} / ${n.qualified} / ${n.replied}`).join("\n") || "- no results yet",
    ].join("\n"),
    schema: ideasSchema,
    maxTokens: 1500,
    temperature: 0.8,
    mock: () => ({
      campaigns: allowed.slice(0, 5).flatMap((niche) =>
        ["Phoenix, AZ", "Tampa, FL"].map((location) => ({ niche, location })),
      ),
    }),
  });
  if (!ideas) return { created: 0, message: "AI gave no campaign ideas" };

  const key = (n: string, l: string) => `${n.trim()}|${l.trim()}`.toLowerCase();
  const seen = new Set(existing.map((c) => key(c.niche, c.location)));
  const rows = ideas.campaigns
    .filter((c) => isAllowed(c.niche))
    .filter((c) => !seen.has(key(c.niche, c.location)) && seen.add(key(c.niche, c.location)))
    .slice(0, count)
    .map((c) => ({
      niche: c.niche.trim().toLowerCase(),
      location: c.location.trim(),
      name: `${c.niche.trim().toLowerCase()} · ${c.location.trim()}`,
      maxLeadsPerRun: AUTO_CAMPAIGN_LEADS_PER_RUN,
      active: true,
    }));
  if (rows.length) await db.insert(campaigns).values(rows);
  return { created: rows.length, message: `AI added ${rows.length} campaigns${rows.length ? `: ${rows.map((r) => r.name).join(", ")}` : ""}` };
}
