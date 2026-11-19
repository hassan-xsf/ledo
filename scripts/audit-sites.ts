import "@/lib/load-env";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { db, pgLocks } from "@/db";
import { leads } from "@/db/schema";
import { defaultOptions } from "@/lib/scraper/scrape";
import { auditHomepage } from "@/lib/scraper/site-audit";

/**
 * One-off: audit the homepage of leads scraped before site audits existed.
 *
 *   npx tsx scripts/audit-sites.ts [--limit N]
 */

const CONCURRENCY = 2; // 1 vCPU box; each audit is one fetch + a cheerio parse.

async function main() {
  const i = process.argv.indexOf("--limit");
  const limit = i > 0 ? Number(process.argv[i + 1]) : 1000;
  if (!Number.isInteger(limit) || limit <= 0) throw new Error("--limit needs a positive integer");

  const todo = await db
    .select({ id: leads.id, url: leads.websiteUrl })
    .from(leads)
    .where(and(inArray(leads.status, ["demo_ready", "qualified", "handoff"]), isNull(leads.siteAudit)))
    .orderBy(leads.id)
    .limit(limit);
  const opts = defaultOptions();
  let done = 0;
  let failed = 0;
  let next = 0;
  const worker = async () => {
    while (next < todo.length) {
      const lead = todo[next++];
      try {
        const siteAudit = await auditHomepage(lead.url, opts);
        await db.update(leads).set({ siteAudit }).where(eq(leads.id, lead.id));
        done++;
        console.log(`#${lead.id} ${lead.url}: ${siteAudit.score} ${siteAudit.issues.map((x) => x.code).join(",")}`);
      } catch (err) {
        failed++;
        console.log(`#${lead.id} ${lead.url}: skipped (${err instanceof Error ? err.message : String(err)})`);
      }
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  console.log(`audited ${done}/${todo.length}, ${failed} unreachable`);
  return 0;
}

main()
  .catch((err: unknown) => {
    console.error(err instanceof Error ? (err.stack ?? err.message) : err);
    return 1;
  })
  .then(async (code) => {
    await Promise.all([db.$client.end({ timeout: 5 }), pgLocks.end({ timeout: 5 })]).catch(() => undefined);
    process.exit(code);
  });
