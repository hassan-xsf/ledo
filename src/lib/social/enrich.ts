import type { SocialLead } from "@/db/schema";
import { getSettings, type Settings } from "@/lib/settings";
import type { JobOptions, JobResult, SocialProfile } from "@/lib/types";
import { ProviderLimitError } from "@/providers/config";
import { facebookPages } from "@/providers/facebook";
import { instagramProfiles } from "@/providers/instagram";
import { claimSocial, recordSocialFailure, releaseSocial, transitionSocial } from "./leads";
import { classifyLinks, extractWhatsapp, isAdvertiser, lastPostAt, sortedPosts } from "./signals";

/**
 * social-enrich: fetch the public profile of each found account (followers,
 * bio, links, recent posts). A free pre-filter on search-snippet follower
 * counts runs first so paid lookups aren't wasted.
 */
export async function runSocialEnrichJob(opts: JobOptions = {}): Promise<JobResult> {
  const settings = await getSettings();
  const cfg = settings.social;
  const batch = await claimSocial("found", opts.limit ?? cfg.enrichBatch, opts.leadId);
  if (batch.length === 0) return { processed: 0, succeeded: 0, failed: 0, message: "No accounts waiting for enrichment" };

  const result: JobResult = { processed: 0, succeeded: 0, failed: 0 };
  const todo = [];
  for (const lead of batch) {
    if (lead.followers !== null && ((lead.followers < cfg.minFollowers && !isAdvertiser(lead)) || lead.followers > cfg.maxFollowers)) {
      result.processed++;
      await transitionSocial(lead, "rejected", {
        message: `Pre-filter: ${lead.followers} followers in search snippet (allowed ${cfg.minFollowers}-${cfg.maxFollowers})`,
        patch: { rejectReason: `${lead.followers} followers` },
      });
    } else {
      todo.push(lead);
    }
  }

  // Platforms fail independently: a Facebook block must not discard paid Instagram results.
  const profiles = new Map<string, SocialProfile | null>();
  const fetchers = { instagram: instagramProfiles, facebook: facebookPages } as const;
  const notes: string[] = [];
  const ok: SocialLead[] = [];
  for (const [platform, fetch] of Object.entries(fetchers)) {
    const leads = todo.filter((l) => l.platform === platform);
    if (leads.length === 0) continue;
    try {
      for (const [k, v] of await fetch(leads.map((l) => l.handle))) profiles.set(`${platform}:${k}`, v);
      ok.push(...leads);
    } catch (err) {
      await releaseSocial(leads.map((l) => l.id), err instanceof ProviderLimitError ? 60 : undefined);
      if (err instanceof ProviderLimitError) {
        notes.push(`${platform}: ${err.message}`);
        continue;
      }
      for (const lead of leads) await recordSocialFailure(lead, err);
      result.processed += leads.length;
      result.failed += leads.length;
    }
  }

  for (const lead of ok) {
    const key = `${lead.platform}:${lead.handle}`;
    if (!profiles.has(key)) {
      await releaseSocial([lead.id], 60); // not fetched this run (rate limit / daily cap)
      continue;
    }
    result.processed++;
    const p = profiles.get(key);
    try {
      if (!p) {
        await transitionSocial(lead, "rejected", { message: "Account not found or not public", patch: { rejectReason: "not found" } });
        continue;
      }
      await transitionSocial(lead, "enriched", {
        message: p.partial
          ? `Counts only (${p.followers ?? "?"} followers); bio taken from the search snippet. Use Apify for posts and comments`
          : `Profile fetched: ${p.followers ?? "?"} followers, ${p.posts.length} recent posts`,
        patch: profilePatch(p, lead, cfg),
      });
      result.succeeded++;
    } catch (err) {
      result.failed++;
      await recordSocialFailure(lead, err);
    }
  }
  return notes.length ? { ...result, message: notes.join("; ") } : result;
}

/** Lead columns from a fetched profile (also used by the extension's Recreate). */
export function profilePatch(p: SocialProfile, lead: Pick<SocialLead, "followers" | "seedText">, cfg: Settings["social"]) {
  const whatsapp = extractWhatsapp(p.bio, p.externalUrls, cfg.defaultDialCode, p.businessPhone);
  return {
    displayName: p.displayName ?? null,
    bio: p.bio ?? (p.partial ? lead.seedText : null),
    category: p.category ?? null,
    followers: p.followers ?? lead.followers,
    following: p.following ?? null,
    postsCount: p.postsCount ?? null,
    isBusiness: p.isBusiness ?? null,
    isPrivate: p.isPrivate ?? null,
    profilePicUrl: p.profilePicUrl ?? null,
    externalUrls: p.externalUrls,
    linkType: classifyLinks(p.externalUrls),
    businessEmail: p.businessEmail?.toLowerCase() ?? null,
    businessPhone: p.businessPhone ?? null,
    whatsapp,
    facebookPage: p.platform === "facebook" ? p.handle : (p.linkedPage ?? null),
    runningAds: p.runningAds ?? null,
    lastPostAt: lastPostAt(p.posts),
    posts: sortedPosts(p.posts).slice(0, 12),
    related: p.related.slice(0, 30),
    enrichedAt: new Date(),
  };
}
