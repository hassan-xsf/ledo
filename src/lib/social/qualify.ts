import { and, desc, eq, inArray, isNotNull } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { socialLeads, socialSources, type SocialLead } from "@/db/schema";
import { getSettings, nicheNames, type Settings } from "@/lib/settings";
import type { JobOptions, JobResult, SocialAiVerdict } from "@/lib/types";
import { aiAvailable, askJson } from "@/providers/ai";
import { syncOfferMode } from "@/lib/pipeline/offer-mode";
import { claimSocial, insertSeeds, recordSocialFailure, transitionSocial } from "./leads";
import { countryReject, isAdvertiser, painScore, painSignals, sortedPosts } from "./signals";

/**
 * social-qualify. Keep: sells products, no real website, posted recently,
 * enough buying questions in the comments, and the AI agrees it's a real
 * seller in the right niche. The first failed check becomes rejectReason.
 */

const verdictSchema = z.object({
  isSeller: z.boolean(),
  niche: z.string().default(""),
  market: z.string().default(""),
  country: z.string().default(""),
  language: z.string().default(""),
  products: z.array(z.object({ name: z.string(), price: z.string().optional() })).default([]),
  nicheMatch: z.boolean().default(true),
  confidence: z.number().min(0).max(1),
  reason: z.string().default(""),
});

type Cfg = Settings["social"];

/** Rule checks that need no AI. Returns the reason to reject, or null. */
export function ruleReject(lead: SocialLead, cfg: Cfg, pain: number | null, now = Date.now()): string | null {
  if (lead.isPrivate) return "private account";
  const country = countryReject(lead);
  if (country) return country;
  if (!lead.bio && lead.posts.length === 0) return "no public bio or posts";
  if (lead.followers !== null && lead.followers < cfg.minFollowers && !isAdvertiser(lead)) return `only ${lead.followers} followers`;
  if (lead.followers !== null && lead.followers > cfg.maxFollowers) return `${lead.followers} followers (too big)`;
  if (cfg.rejectIfWebsite && lead.linkType === "website") return "already has a website";
  if (lead.lastPostAt && now - lead.lastPostAt.getTime() > cfg.maxDaysSinceLastPost * 86_400_000) {
    return `last post ${Math.floor((now - lead.lastPostAt.getTime()) / 86_400_000)} days ago`;
  }
  if (pain === null && cfg.requirePainData) return "no comments to score";
  if (pain !== null && pain < cfg.painThreshold) return `pain score ${pain} < ${cfg.painThreshold}`;
  return null;
}

export async function runSocialQualifyJob(opts: JobOptions = {}): Promise<JobResult> {
  const settings = await getSettings();
  const cfg = settings.social;
  const batch = await claimSocial("enriched", opts.limit ?? cfg.qualifyBatch, opts.leadId);
  if (batch.length === 0) return { processed: 0, succeeded: 0, failed: 0, message: "No enriched accounts to qualify" };

  const useAi = cfg.useAi && aiAvailable();
  const [feedback, niches] = await Promise.all([useAi ? skipFeedback() : Promise.resolve(""), sourceNiches(batch)]);
  const result: JobResult = { processed: 0, succeeded: 0, failed: 0 };
  let lookalikes = 0;

  for (const lead of batch) {
    result.processed++;
    try {
      const pain = painSignals(lead.posts, cfg);
      const score = painScore(pain);
      const base = { painScore: score, pain };
      const reason = ruleReject(lead, cfg, score);
      if (reason) {
        await transitionSocial(lead, "rejected", { message: `Rejected: ${reason}`, patch: { ...base, rejectReason: reason } });
        continue;
      }

      const niche = (lead.sourceId ? niches.get(lead.sourceId) : undefined) ?? (nicheNames(settings.niches, "social").join(", ") || undefined);
      const verdict = useAi ? await aiVerdict(lead, niche, feedback, settings) : null;
      // A failed AI call (rate limit) must not wave the lead through: retry later instead.
      if (useAi && !verdict) throw new Error("AI check failed, retrying");
      const aiReason = !verdict
        ? null
        : !verdict.isSeller
          ? `AI: not a seller (${verdict.reason})`
          : countryReject(lead, verdict.country)
            ? `Not a target country: ${countryReject(lead, verdict.country)} (${verdict.market || "no market"})`
          : verdict.confidence < cfg.minAiConfidence
            ? `AI unsure (${verdict.confidence.toFixed(2)}): ${verdict.reason}`
            : !verdict.nicheMatch
              ? `AI: wrong niche (${verdict.niche})`
              : null;
      if (aiReason) {
        await transitionSocial(lead, "rejected", { message: `Rejected: ${aiReason}`, patch: { ...base, ai: verdict, rejectReason: aiReason.slice(0, 200) } });
        continue;
      }

      await transitionSocial(lead, "qualified", {
        message: `Qualified: pain ${score ?? "unknown"}${verdict ? `, ${verdict.niche}, ${verdict.products.length} products` : ""}`,
        patch: { ...base, ai: verdict, rejectReason: null, qualifiedAt: new Date() },
      });
      result.succeeded++;
      if (cfg.lookalikes) lookalikes += await addLookalikes(lead);
    } catch (err) {
      result.failed++;
      await recordSocialFailure(lead, err);
    }
  }
  // Products mode has no build step: qualified sellers are ready for a draft right away.
  if (settings.offer.mode === "products") await syncOfferMode("products");
  return { ...result, message: lookalikes ? `${lookalikes} lookalike accounts added` : undefined };
}

/** Every win seeds the next batch: accounts a qualified lead tags, collabs with or shows as related. */
async function addLookalikes(lead: SocialLead): Promise<number> {
  if (lead.platform !== "instagram") return 0;
  const handles = new Set([...lead.related, ...lead.posts.flatMap((p) => p.tagged)]);
  handles.delete(lead.handle);
  return insertSeeds(
    [...handles].slice(0, 20).map((h) => ({ platform: "instagram" as const, handle: h, sourceId: lead.sourceId, foundVia: `lookalike of @${lead.handle}` })),
  );
}

async function sourceNiches(batch: SocialLead[]): Promise<Map<number, string>> {
  const ids = [...new Set(batch.map((l) => l.sourceId).filter((id): id is number => !!id))];
  if (!ids.length) return new Map();
  const rows = await db.select({ id: socialSources.id, niche: socialSources.niche }).from(socialSources).where(inArray(socialSources.id, ids));
  return new Map(rows.filter((r) => r.niche).map((r) => [r.id, r.niche!]));
}

/** Recent intern skips, fed to the AI so its filter learns what to drop. */
async function skipFeedback(): Promise<string> {
  const rows = await db
    .select({ handle: socialLeads.handle, bio: socialLeads.bio, reason: socialLeads.skipReason, note: socialLeads.skipNote })
    .from(socialLeads)
    .where(and(eq(socialLeads.status, "skipped"), isNotNull(socialLeads.skipReason)))
    .orderBy(desc(socialLeads.updatedAt))
    .limit(10);
  return rows
    .filter((r) => r.reason !== "cant_message")
    .map((r) => `- @${r.handle} (bio: ${(r.bio ?? "").slice(0, 100).replace(/\s+/g, " ")}) was skipped by a person: ${r.reason}${r.note ? `, ${r.note}` : ""}`)
    .join("\n");
}

function brief(lead: SocialLead, niche: string | undefined): string {
  const posts = sortedPosts(lead.posts).slice(0, 10);
  return [
    `Platform: ${lead.platform}`,
    `Handle: @${lead.handle}${lead.displayName ? ` (${lead.displayName})` : ""}`,
    lead.category ? `Category: ${lead.category}` : "",
    `Followers: ${lead.followers ?? "unknown"}`,
    `Bio: ${lead.bio ?? ""}`,
    `Bio links: ${lead.externalUrls.join(", ") || "none"}`,
    niche ? `Expected niche: ${niche}` : "Expected niche: any",
    "Recent post captions:",
    ...posts.map((p, i) => `${i + 1}. ${(p.caption ?? "").replace(/\s+/g, " ").slice(0, 220)}`),
    "Some comments:",
    ...posts.flatMap((p) => p.comments.slice(0, 3)).slice(0, 15).map((c) => `- ${c.slice(0, 100)}`),
  ]
    .filter(Boolean)
    .join("\n");
}

export async function aiVerdict(lead: SocialLead, niche: string | undefined, feedback: string, settings: Settings): Promise<SocialAiVerdict | null> {
  return askJson({
    task: "qualify_social",
    system: [
      "You review public Instagram/Facebook accounts for a web studio that builds websites for small local service businesses.",
      "isSeller: true only if the account is a real small local business that does the expected niche's work for customers itself (e.g. an HVAC contractor, plumber, electrician, roofer or landscaping crew) in a city or area.",
      "isSeller false for: personal accounts, employees, influencers, artists, meme/fan/inspiration/repost pages, magazines, tourism or government pages, charities, architects or designers with no install crew, manufacturers, suppliers, nurseries/stores, equipment brands, franchises and big companies, and anything outside the niche (spas, salons, restaurants, real estate...).",
      "products: up to 8 products you can see in captions, with the price exactly as written if shown.",
      "country: ISO 3166-1 alpha-2 code of the country they work in (US, CA, GB, AU, AE, IN, PK, BR...), from bio, captions, phone, place names and language; \"\" if you really can't tell.",
      "market: city/country they sell in. language: main language of captions (e.g. English, Urdu, Roman Urdu, Arabic).",
      "nicheMatch: true if they fit the expected niche (always true when the niche is 'any').",
      "confidence: 0 to 1. reason: one short sentence.",
      feedback ? `People reviewing your earlier picks skipped these accounts; avoid similar ones:\n${feedback}` : "",
      'Return {"isSeller":bool,"niche":string,"market":string,"country":string,"language":string,"products":[{"name":string,"price":string}],"nicheMatch":bool,"confidence":number,"reason":string}.',
    ]
      .filter(Boolean)
      .join("\n"),
    user: brief(lead, niche),
    schema: verdictSchema,
    mock: () => mockVerdict(lead, niche, settings),
    maxTokens: 600,
  });
}

const SELLER_HINT = /dm to order|order (?:now|on|via)|whats\s?app|delivery|cod\b|cash on delivery|price|rs\.?\s?\d|pkr|aed|\$\s?\d|shipping|booking|in stock|available|inbox/i;
const PRICE = /(?:rs\.?|pkr|aed|usd|\$|£|€)\s?[\d,]+(?:\.\d+)?|[\d,]+\s?(?:rs|pkr|aed|\/-)/i;

/** Stand-in for the model: keyword heuristics over bio and captions. */
function mockVerdict(lead: SocialLead, niche: string | undefined, settings: Settings): SocialAiVerdict {
  void settings;
  const text = [lead.bio, ...lead.posts.map((p) => p.caption)].filter(Boolean).join("\n");
  const seller = SELLER_HINT.test(text) || !!lead.whatsapp;
  const products = lead.posts
    .map((p) => {
      const caption = (p.caption ?? "").replace(/\s+/g, " ").trim();
      const price = PRICE.exec(caption)?.[0];
      return price ? { name: caption.replace(price, "").split(/[.!\n|]/)[0].trim().slice(0, 60), price } : null;
    })
    .filter((x): x is { name: string; price: string } => !!x)
    .slice(0, 8);
  return {
    isSeller: seller,
    niche: niche ?? lead.category ?? "products",
    market: "",
    country: "",
    language: /\b(hai|kya|kitne|aap|bhai|ji)\b/i.test(text) ? "Roman Urdu" : "English",
    products,
    nicheMatch: true,
    confidence: seller ? 0.75 : 0.3,
    reason: seller ? "Bio or captions mention ordering, prices or delivery" : "No selling signals in bio or captions",
  };
}
