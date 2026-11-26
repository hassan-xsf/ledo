/**
 * Move old leads out of the live DB into the archive DB, and bring them back.
 *
 *   npm run archive                 dry run: what would be archived / kept
 *   npm run archive -- --apply      copy to the archive, check the copy, then delete from live
 *   npm run archive -- restore      copy every archived lead back into live (skips ones live already has)
 *
 * Kept in live: website leads in the Viewed tab (real views, websiteViewers) or already followed up, social leads that viewed theirs, replied/won leads,
 * leads in a website niche that's on (Settings → Niches). Campaigns, settings and suppressions are never touched.
 * Archive DB: ARCHIVE_DATABASE_URL, else DATABASE_URL with the database name ledo_archive. It has the same tables
 * with no foreign keys or unique indexes (storage only), so re-archiving a lead just replaces its rows.
 */
import "@/lib/load-env";
import postgres from "postgres";
import { DEFAULT_SETTINGS } from "@/lib/settings";
import { VIEWER_DONE, websiteViewers } from "@/lib/outreach/viewers";

const liveUrl = process.env.DATABASE_URL!;
const archiveUrl = process.env.ARCHIVE_DATABASE_URL || liveUrl.replace(/\/[^/?]+(\?|$)/, "/ledo_archive$1");
if (archiveUrl === liveUrl) throw new Error("Archive URL equals the live URL");
const live = postgres(liveUrl, { max: 2, onnotice: () => {} });
const arch = postgres(archiveUrl, { max: 2, onnotice: () => {} });

/** Parent table, its child tables and their foreign key column. */
const GROUPS = [
  { parent: "leads", children: [["lead_events", "lead_id"], ["outreach_messages", "lead_id"]] },
  { parent: "social_leads", children: [["social_events", "lead_id"], ["social_messages", "lead_id"]] },
] as const;
const BATCH = 300;

type Sql = typeof live;
const chunks = <T>(xs: T[], n: number) => Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n));
const rows = (db: Sql, table: string, col: string, ids: number[]) =>
  db.unsafe(`select coalesce(json_agg(t), '[]'::json) as j from (select * from ${table} where ${col} = any($1::int[])) t`, [ids]).then((r) => r[0].j as unknown[]);
const insert = (db: Sql, table: string, data: unknown[], tail = "") =>
  db.unsafe(`insert into ${table} select * from json_populate_recordset(null::${table}, $1::json) ${tail}`, [data] as never);

async function keepIds() {
  const niches = DEFAULT_SETTINGS.niches.list.filter((n) => n.website).map((n) => n.name);
  // Real viewers by the Viewed tab's own rule (viewSkip drops scanners, VPNs, link scans), plus ones already followed up.
  const viewers = (await websiteViewers()).map((v) => v.lead.id);
  const web = await live`
    select id from leads where status in ('replied', 'won') or lower(niche) = any(${niches})
    union select distinct lead_id from lead_events where type = ${VIEWER_DONE}`;
  const social = await live`select id from social_leads where status in ('replied', 'won') or view_follow_up is not null`;
  return { leads: new Set([...viewers, ...web.map((r) => r.id as number)]), social_leads: new Set(social.map((r) => r.id as number)) };
}

async function archive(apply: boolean) {
  const keep = await keepIds();
  for (const g of GROUPS) {
    const all = (await live.unsafe(`select id from ${g.parent} order by id`)).map((r) => r.id as number);
    const move = all.filter((id) => !keep[g.parent].has(id)).slice(0, LIMIT);
    console.log(`${g.parent}: keep ${all.length - move.length}, archive ${move.length}`);
    if (!apply) continue;
    for (const ids of chunks(move, BATCH)) {
      const copied: Record<string, number> = {};
      await arch.begin(async (tx) => {
        for (const [table, col] of [[g.parent, "id"], ...g.children]) {
          const data = await rows(live, table, col, ids);
          await tx.unsafe(`delete from ${table} where ${col} = any($1::int[])`, [ids]);
          if (data.length) await insert(tx as unknown as Sql, table, data);
          copied[table] = data.length;
        }
      });
      // Delete from live only what the archive now holds row for row; children go with the parent (on delete cascade).
      for (const [table, col] of [[g.parent, "id"], ...g.children]) {
        const [a] = await arch.unsafe(`select count(*)::int n from ${table} where ${col} = any($1::int[])`, [ids]);
        if (a.n !== copied[table]) throw new Error(`${table}: archive has ${a.n} rows, expected ${copied[table]}; nothing deleted for this batch`);
      }
      await live.unsafe(`delete from ${g.parent} where id = any($1::int[])`, [ids]);
      process.stdout.write(".");
    }
    if (apply) console.log(` ${g.parent} archived`);
  }
}

async function restore() {
  for (const g of GROUPS) {
    const ids = (await arch.unsafe(`select id from ${g.parent} order by id`)).map((r) => r.id as number);
    let back = 0;
    let skipped = 0;
    for (const batch of chunks(ids, BATCH)) {
      await live.begin(async (tx) => {
        const t = tx as unknown as Sql;
        // A lead live already has (same id, or same domain / handle found again since) is left as it is.
        const ins = await insert(t, g.parent, await rows(arch, g.parent, "id", batch), "on conflict do nothing returning id");
        const got = ins.map((r) => r.id as number);
        back += got.length;
        skipped += batch.length - got.length;
        if (!got.length) return;
        for (const [table, col] of g.children) {
          const data = await rows(arch, table, col, got);
          if (data.length) await insert(t, table, data, "on conflict do nothing");
        }
      });
      process.stdout.write(".");
    }
    console.log(` ${g.parent}: ${back} restored, ${skipped} already in live`);
  }
  // Restored rows keep their ids: move each sequence past the highest one.
  for (const table of GROUPS.flatMap((g) => [g.parent, ...g.children.map((c) => c[0])])) {
    await live.unsafe(`select setval(pg_get_serial_sequence('${table}', 'id'), greatest((select max(id) from ${table}), 1))`);
  }
}

const args = process.argv.slice(2);
/** --limit N: archive only the first N per table (a trial run). */
const LIMIT = args.includes("--limit") ? Number(args[args.indexOf("--limit") + 1]) : undefined;
(args[0] === "restore" ? restore() : archive(args.includes("--apply")))
  .then(() => Promise.all([live.end(), arch.end()]))
  .then(() => process.exit(0))
  .catch((e) => {
    console.error(e);
    process.exit(1);
  });
