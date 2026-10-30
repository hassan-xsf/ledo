import { and, isNotNull, like, ne } from "drizzle-orm";
import { db } from "@/db";
import { leads, socialLeads, type Lead } from "@/db/schema";
import { env } from "@/lib/env";
import { slugify } from "@/lib/pipeline/leads";
import { demoUrlForSlug, type BuildRequest } from "./client";

/** Path of the webhook route the builder calls back on. */
export const BUILDER_CALLBACK_PATH = "/api/webhooks/builder";

/** "Sophora Landscape LLC" -> "sophora-landscape-demo" (before uniqueness suffixing). */
export function baseDemoSlug(lead: Pick<Lead, "id" | "businessName" | "domain">): string {
  // Kyne subdomains are max 32 chars: 24 + "-demo" + "-NN".
  const name = slugify(lead.businessName, 24) || slugify(lead.domain.split(".")[0] ?? "", 24) || `lead-${lead.id}`;
  return `${name}-demo`;
}

/** Pick the first free slug among base, base-2, base-3… given slugs already taken. */
export function nextFreeSlug(base: string, taken: Iterable<string>): string {
  const used = new Set(taken);
  if (!used.has(base)) return base;
  for (let n = 2; ; n++) {
    const candidate = `${base}-${n}`;
    if (!used.has(candidate)) return candidate;
  }
}

/**
 * The lead's demo slug: reuses the one it already has (retries keep their
 * URL), otherwise a fresh one that no other lead's demoSlug uses.
 */
export async function uniqueDemoSlug(lead: Pick<Lead, "id" | "businessName" | "domain" | "demoSlug">): Promise<string> {
  if (lead.demoSlug) return lead.demoSlug;
  const base = baseDemoSlug(lead);
  const rows = await db
    .select({ slug: leads.demoSlug })
    .from(leads)
    .where(and(isNotNull(leads.demoSlug), like(leads.demoSlug, `${base}%`), ne(leads.id, lead.id)));
  return nextFreeSlug(base, [...rows.map((r) => r.slug!), ...(await takenSocialSlugs(base))]);
}

/** Demo slugs starting with `base` used by social leads (both kinds share one subdomain space). */
export async function takenSocialSlugs(base: string, exceptId?: number): Promise<string[]> {
  const rows = await db
    .select({ slug: socialLeads.demoSlug })
    .from(socialLeads)
    .where(and(isNotNull(socialLeads.demoSlug), like(socialLeads.demoSlug, `${base}%`), exceptId ? ne(socialLeads.id, exceptId) : undefined));
  return rows.map((r) => r.slug!);
}

/** Website-lead demo slugs starting with `base`. */
export async function takenLeadSlugs(base: string): Promise<string[]> {
  const rows = await db.select({ slug: leads.demoSlug }).from(leads).where(and(isNotNull(leads.demoSlug), like(leads.demoSlug, `${base}%`)));
  return rows.map((r) => r.slug!);
}

/** Assemble the payload sent to the builder API. */
export function buildRequestForLead(lead: Lead, slug: string): BuildRequest {
  const expectedUrl = demoUrlForSlug(slug);
  return {
    leadId: lead.id,
    slug,
    subdomain: slug,
    host: new URL(expectedUrl).host,
    expectedUrl,
    businessName: lead.businessName,
    niche: lead.niche,
    websiteUrl: lead.websiteUrl,
    domain: lead.domain,
    contact: {
      email: lead.primaryEmail ?? lead.emails[0] ?? null,
      emails: lead.emails,
      phone: lead.phone,
      address: lead.address,
    },
    rating: lead.rating,
    reviewCount: lead.reviewCount,
    branding: lead.branding,
    callbackUrl: `${env.APP_URL.replace(/\/+$/, "")}${BUILDER_CALLBACK_PATH}`,
    callbackSecretHeader: "x-ledo-secret",
    ...(env.BUILDER_WEBHOOK_SECRET ? { callbackSecret: env.BUILDER_WEBHOOK_SECRET } : {}),
  };
}
