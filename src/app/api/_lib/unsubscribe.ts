import { eq } from "drizzle-orm";
import { db } from "@/db";
import { leads, suppressions, type Lead } from "@/db/schema";
import { parseUnsubscribeToken, verifyUnsubscribeToken } from "@/lib/outreach/templates";
import { logEvent, transitionLead } from "@/lib/pipeline/leads";

/** The lead an unsubscribe token belongs to, or null if the token is bad. */
export async function leadForToken(token: string): Promise<Lead | null> {
  const leadId = parseUnsubscribeToken(token);
  if (leadId === null || !verifyUnsubscribeToken(leadId, token)) return null;
  const [lead] = await db.select().from(leads).where(eq(leads.id, leadId)).limit(1);
  return lead ?? null;
}

/** Lowercased, de-duplicated addresses to suppress for a lead. */
function suppressionValues(lead: Lead, includeDomain: boolean): string[] {
  const values = new Set<string>();
  for (const email of [lead.primaryEmail, ...lead.emails]) {
    const v = email?.trim().toLowerCase();
    if (v) values.add(v);
  }
  // A lead reached only by contact form has no address; block the domain instead.
  if (includeDomain || values.size === 0) values.add(lead.domain.toLowerCase());
  return [...values];
}

export type UnsubscribeResult =
  | { ok: true; leadId: number; suppressed: string[]; alreadySuppressed: boolean }
  | { ok: false; error: "invalid_token" };

/**
 * Honour an unsubscribe: add the lead's emails (and optionally its domain) to
 * the suppression list and move the lead to `suppressed`. Idempotent.
 */
export async function unsubscribeByToken(
  token: string,
  opts: { includeDomain?: boolean; via: "page" | "one-click" },
): Promise<UnsubscribeResult> {
  const lead = await leadForToken(token);
  if (!lead) return { ok: false, error: "invalid_token" };

  const values = suppressionValues(lead, opts.includeDomain ?? false);
  const reason = `Unsubscribed (lead #${lead.id}, ${opts.via})`;
  await db
    .insert(suppressions)
    .values(values.map((value) => ({ value, reason })))
    .onConflictDoNothing({ target: suppressions.value });

  const alreadySuppressed = lead.status === "suppressed";
  const message = `Unsubscribed via ${opts.via === "page" ? "unsubscribe page" : "one-click link"}`;
  if (alreadySuppressed) {
    await logEvent(lead.id, "manual", "unsubscribed", `${message} (already suppressed)`, { suppressed: values });
  } else {
    await transitionLead(lead, "suppressed", { stage: "manual", message, data: { suppressed: values } });
  }
  return { ok: true, leadId: lead.id, suppressed: values, alreadySuppressed };
}
