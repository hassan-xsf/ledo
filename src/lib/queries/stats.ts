import { sql } from "drizzle-orm";
import { db } from "@/db";

export const STAT_KINDS = ["forms", "insta", "fb", "other", "skipped"] as const;
export type StatKind = (typeof STAT_KINDS)[number];
export type DayStats = Record<StatKind, number> & { day: string };

/**
 * Manual work per person per UTC day, read from the logs the extension and /social already write:
 * forms = contact forms sent by hand, insta/fb/other = social DMs (incl. follow-ups), skipped = leads skipped.
 */
export async function workStats(days = 90): Promise<{ who: string; day: string; kind: StatKind; n: number }[]> {
  const rows = await db.execute<{ who: string; day: string; kind: StatKind; n: number }>(sql`
    with acts as (
      select coalesce(sent_at, created_at) as at, sent_by as who, 'forms' as kind
        from outreach_messages where channel = 'form' and status = 'sent' and sent_by is not null
      union all
      select created_at, actor,
             case channel when 'instagram' then 'insta' when 'messenger' then 'fb' else 'other' end
        from social_messages where direction = 'out' and actor is not null
      union all
      select created_at, actor, 'skipped' from social_events where to_status = 'skipped' and actor is not null
      union all
      select created_at, data->>'by', 'skipped' from lead_events where message like 'Skipped by %' and data->>'by' is not null
    )
    select who, to_char(at at time zone 'UTC', 'YYYY-MM-DD') as day, kind, count(*)::int as n
      from acts
     where at >= now() - make_interval(days => ${days})
     group by 1, 2, 3
  `);
  return [...rows];
}

/** One row per active day, newest first, optionally for one person. */
export function byDay(rows: Awaited<ReturnType<typeof workStats>>, who?: string): DayStats[] {
  const map = new Map<string, DayStats>();
  for (const r of rows) {
    if (who && r.who !== who) continue;
    const d = map.get(r.day) ?? { day: r.day, forms: 0, insta: 0, fb: 0, other: 0, skipped: 0 };
    d[r.kind] += r.n;
    map.set(r.day, d);
  }
  return [...map.values()].sort((a, b) => b.day.localeCompare(a.day));
}

/** Products-mode A/B: leads pitched (no demo slug, contacted) and replies, per variant (even id = A, see src/lib/offer.ts). */
export async function pitchStats(): Promise<{ variant: "A" | "B"; kind: "website" | "social"; contacted: number; replied: number }[]> {
  const rows = await db.execute<{ variant: "A" | "B"; kind: "website" | "social"; contacted: number; replied: number }>(sql`
    select case when id % 2 = 0 then 'A' else 'B' end as variant, 'website' as kind,
           count(*)::int as contacted, count(*) filter (where status in ('replied', 'won'))::int as replied
      from leads where demo_slug is null and contacted_at is not null group by 1
    union all
    select case when id % 2 = 0 then 'A' else 'B' end, 'social',
           count(*)::int, count(*) filter (where replied_at is not null)::int
      from social_leads where demo_slug is null and contacted_at is not null group by 1
    order by 1, 2
  `);
  return [...rows];
}
