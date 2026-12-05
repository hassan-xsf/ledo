import "@/lib/load-env";
import { eq, inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import { leads } from "@/db/schema";
import { logEvent } from "@/lib/pipeline/leads";
import { acceptsMail } from "@/lib/outreach/email";

/**
 * Remove emails on domains with no mail server from leads not yet emailed. Run on the VM (DNS fails on Windows).
 *   npx tsx scripts/drop-dead-emails.ts [--apply]
 */
const apply = process.argv.includes("--apply");
const rows = await db
  .select()
  .from(leads)
  .where(sql`${inArray(leads.status, ["qualified", "demo_ready", "handoff", "paused"])} and jsonb_array_length(${leads.emails}) > 0`);

const domainOk = new Map<string, boolean>();
const dom = (e: string) => e.split("@")[1]?.toLowerCase() ?? "";
const doms = [...new Set(rows.flatMap((l) => l.emails.map(dom)))];
for (let i = 0; i < doms.length; i += 20) {
  await Promise.all(doms.slice(i, i + 20).map(async (d) => domainOk.set(d, await acceptsMail(`x@${d}`))));
}

let changed = 0;
for (const l of rows) {
  const emails = l.emails.filter((e) => domainOk.get(dom(e)) !== false);
  if (emails.length === l.emails.length) continue;
  changed++;
  const gone = l.emails.filter((e) => !emails.includes(e));
  console.log(l.id, l.status, gone.join(", "), emails.length ? "" : l.contactForm ? "(form left)" : "(NO CONTACT LEFT)");
  if (!apply) continue;
  const primaryEmail = l.primaryEmail && emails.includes(l.primaryEmail) ? l.primaryEmail : (emails[0] ?? null);
  await db.update(leads).set({ emails, primaryEmail }).where(eq(leads.id, l.id));
  await logEvent(l.id, "outreach", "email_dropped", `Removed ${gone.join(", ")}: the domain has no mail server`);
}
console.log(`${rows.length} leads checked, ${doms.length} domains, ${[...domainOk.values()].filter((v) => !v).length} dead, ${changed} leads ${apply ? "fixed" : "would change"}`);
process.exit(0);
