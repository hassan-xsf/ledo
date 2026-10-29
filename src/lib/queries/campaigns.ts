import { asc, desc, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { campaigns, leads, type Campaign } from "@/db/schema";
import type { LeadStatus } from "@/lib/types";

export interface CampaignWithCounts extends Campaign {
  leadCount: number;
  byStatus: Partial<Record<LeadStatus, number>>;
}

export async function listCampaigns(): Promise<CampaignWithCounts[]> {
  const [rows, counts] = await Promise.all([
    db.select().from(campaigns).orderBy(desc(campaigns.active), desc(campaigns.createdAt)),
    db
      .select({ campaignId: leads.campaignId, status: leads.status, n: sql<number>`count(*)::int`.mapWith(Number) })
      .from(leads)
      .groupBy(leads.campaignId, leads.status),
  ]);
  const by = new Map<number, Partial<Record<LeadStatus, number>>>();
  for (const c of counts) {
    if (c.campaignId == null) continue;
    const m = by.get(c.campaignId) ?? {};
    m[c.status] = c.n;
    by.set(c.campaignId, m);
  }
  return rows.map((r) => {
    const byStatus = by.get(r.id) ?? {};
    const leadCount = Object.values(byStatus).reduce((a, b) => a + (b ?? 0), 0);
    return { ...r, byStatus, leadCount };
  });
}

/** id/name pairs for filter dropdowns. */
export async function campaignOptions() {
  return db.select({ id: campaigns.id, name: campaigns.name }).from(campaigns).orderBy(asc(campaigns.name));
}

export async function getCampaign(id: number) {
  const [row] = await db.select().from(campaigns).where(eq(campaigns.id, id));
  return row ?? null;
}
