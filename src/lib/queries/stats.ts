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
