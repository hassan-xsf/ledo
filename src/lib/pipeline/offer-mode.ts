import { sql } from "drizzle-orm";
import { db } from "@/db";
import { OFFER_URL } from "@/lib/offer";
import type { Settings } from "@/lib/settings";

/** A job holds the row right now (same window as the extension's busy check); leave it to that job. */
const FREE = sql.raw(`(locked_at is null or locked_at < now() - interval '15 minutes')`);

/**
 * Keep leads in step with Settings → Offer. Products: nothing is built, so qualified (and mid-build) leads go straight
 * to demo_ready with demoUrl = OFFER_URL, and social leads still holding a website-demo draft are re-drafted.
 * Websites: leads readied for products (demoUrl = OFFER_URL) go back to qualified to get a demo built.
 * Runs when the mode is saved and after every scrape / social-qualify run; each move is logged on the lead's timeline.
 */
export async function syncOfferMode(mode: Settings["offer"]["mode"]): Promise<number> {
  const [toLeads, toSocial, msg] =
    mode === "products"
      ? [
          sql`status = 'demo_ready', demo_url = ${OFFER_URL}, demo_ready_at = now()`,
          sql`status = 'demo_ready', demo_url = ${OFFER_URL}, demo_ready_at = now(), draft = null, draft_by = null, channel = null`,
          "Products mode: no demo, ready to pitch our tools",
        ]
      : [
          sql`status = 'qualified', demo_url = null, demo_ready_at = null`,
          sql`status = 'qualified', demo_url = null, demo_ready_at = null, draft = null, draft_by = null, channel = null`,
          "Websites mode: sent back to get a demo built",
        ];
  const leadWhere =
    mode === "products" ? sql`status in ('qualified', 'building')` : sql`status in ('demo_ready', 'handoff') and demo_url = ${OFFER_URL}`;
  const socialWhere =
    mode === "products"
      ? sql`(status in ('qualified', 'building') or (status = 'ready' and demo_url is distinct from ${OFFER_URL}))`
      : sql`status in ('demo_ready', 'ready') and demo_url = ${OFFER_URL}`;
  const to = mode === "products" ? "demo_ready" : "qualified";

  const web = await db.execute(sql`
    with old as (select id, status from leads where ${leadWhere} and ${FREE} for update),
    moved as (
      update leads l set ${toLeads}, attempts = 0, last_error = null, next_attempt_at = null, locked_at = null, updated_at = now()
        from old where l.id = old.id returning l.id, old.status as from_status
    )
    insert into lead_events (lead_id, stage, type, message, from_status, to_status)
    select id, 'build', 'status_change', ${msg}, from_status, ${to} from moved
  `);
  const social = await db.execute(sql`
    with old as (select id, status from social_leads where ${socialWhere} and ${FREE} for update),
    moved as (
      update social_leads l set ${toSocial}, attempts = 0, last_error = null, next_attempt_at = null, locked_at = null, updated_at = now()
        from old where l.id = old.id returning l.id, old.status as from_status
    )
    insert into social_events (lead_id, type, message, from_status, to_status)
    select id, 'status_change', ${msg}, from_status, ${to} from moved
  `);
  return (web.count ?? 0) + (social.count ?? 0);
}
