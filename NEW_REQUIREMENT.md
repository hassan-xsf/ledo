# Custom Instagram / Facebook scraper (replaces Apify)

Goal: one self-hosted scraper service that does the 4 jobs Apify does for Ledo today, so
`settings.providers` can point at it instead of Apify and the $4.50/month budget stops
capping the social pipeline.

The scraper must return data in the shapes below. Ledo already normalises everything
into `SocialProfile` / `SocialPost` ([src/lib/types.ts](src/lib/types.ts)), so the cheapest
integration is a service that returns those types directly and a new provider value
`"custom"` next to `"apify"` / `"direct"` / `"graph"`.

## What Apify does today

| # | Operation | Apify actor | Called from | Volume | Cost this month |
|---|---|---|---|---|---|
| 1 | Instagram profile + recent posts | `apify/instagram-profile-scraper` | `instagramProfiles()` [instagram.ts](src/providers/instagram.ts), used by enrich, `accounts` sources, extension Recreate | up to 20 handles per run, every 20 min (≈1,400/day max) | $1.27 |
| 2 | Facebook Page profile | `apify/facebook-pages-scraper` | `facebookPages()` [facebook.ts](src/providers/facebook.ts), used by enrich, extension | same batch as #1 | ≈$0.0056/page (718 waiting ≈ $4) |
| 3 | Instagram hashtag → recent post owners | `apify/instagram-hashtag-scraper` | `instagramHashtagOwners()`, `hashtag` sources | 1 hashtag × 50 posts per run, every 3h | $0.07 |
| 4 | Facebook Ad Library → active advertisers | `curious_coder/facebook-ads-library-scraper` | `adLibraryAdvertisers()`, `ad_library` sources | 1 keyword × 150 ads per run, every 3h | $0.93 |

Search discovery (`site:instagram.com ...`) already runs on our own SearXNG and is **out of scope**.

## Why not just fetch logged-out (what `direct` does)

Already tried, and it fails from the Oracle VM:
- Facebook Page HTML returns **HTTP 400** to the datacenter IP every time (Nov 2026). This stalled enrich for 2 days.
- Instagram `web_profile_info` gets rate limited after a few calls, then only the link-preview fallback works (counts, no bio/posts).

So the custom scraper needs at least one of: residential/mobile proxies, logged-in burner
sessions, or a real headless browser with a believable fingerprint. Plan for all three to
be swappable.

## Contract per operation

General rules for every operation (same as the current providers, the enrich job depends on them):

- Input is a batch. Output is a map `handle -> profile | null`.
  - `null` = account does not exist / not public. Ledo rejects it.
  - **Missing from the map** = not fetched this time (rate limit, timeout). Ledo retries in 60 min.
- Handles are lowercase, without `@`. IG: `[a-z0-9._]{1,30}`. FB: page slug or numeric id.
- When the scraper is blocked or out of quota, throw/return a **limit error**, not empty data. Ledo maps it to `ProviderLimitError` and backs off instead of rejecting leads.
- A platform failing must not affect the other one (already handled in `enrich.ts`).
- Every call is logged through `recordUsage(provider, operation, { ok, detail })` so the dashboard shows usage.

### 1. Instagram profile

Input: `usernames: string[]` (≤ 20).

Output per account (`SocialProfile`, `platform: "instagram"`):

| Field | Required | Used for |
|---|---|---|
| `handle` | yes | key |
| `displayName` | yes | demo store title, drafts |
| `bio` | yes | AI qualify, WhatsApp/phone extraction |
| `category` | nice | AI qualify |
| `followers`, `following`, `postsCount` | **followers required** | min/max follower filter (`minFollowers` 500) |
| `isBusiness`, `isPrivate` | **isPrivate required** | private accounts are rejected |
| `profilePicUrl` | yes | demo store logo |
| `externalUrls` | yes (all bio links, incl. Linktree etc.) | "already has a website" check, WhatsApp links |
| `businessEmail`, `businessPhone` | nice | contact channel |
| `linkedPage` | nice | linked Facebook Page |
| `related` | nice | lookalike seeds |
| `posts` | **yes, latest 10–12** | see below |

Each post (`SocialPost`):

| Field | Required | Used for |
|---|---|---|
| `url` | yes | demo store, drafts |
| `caption` | yes | AI qualify, product names/prices |
| `imageUrl` | **yes, full size** | demo store product photos |
| `timestamp` (ISO) | **yes** | "last post within 30 days" rule |
| `commentsCount`, `likesCount` | nice | |
| `comments: string[]` | nice (up to 10/post) | pain score (price/order/availability questions). Currently `commentsPerPost: 0`, so optional for v1 |
| `tagged: string[]` | nice | tagged/mentioned/co-author accounts, feeds `accounts` sources and lookalikes |

Image URLs from Instagram CDN expire in a few days. The builder fetches them right after
qualify, so that is fine, but don't cache URLs longer than ~24h.

### 2. Facebook Page

Input: page handles/ids (≤ 20).

Output (`SocialProfile`, `platform: "facebook"`):

| Field | Required | Used for |
|---|---|---|
| `handle` | yes | key (must match input, slug or numeric id) |
| `displayName` | yes | |
| `bio` | yes | intro + "about" info joined |
| `category` | yes | AI qualify |
| `followers` | **yes** (followers, else likes) | follower filter |
| `externalUrls` | **yes** | website check |
| `businessEmail`, `businessPhone` | **yes**, main reason FB leads are useful (landscapers list phones) | contact channel, WhatsApp |
| `linkedPage` | nice | linked Instagram username |
| `runningAds` | nice | advertisers skip the min-follower filter |
| `profilePicUrl` | yes | demo logo |
| `posts` | **v2**: latest 10 with caption, image, timestamp | today FB leads have `posts: []`, so the "last post" rule is skipped and demo stores have no photos |

### 3. Instagram hashtag owners

Input: `hashtag` (no `#`), `limit` (≈50).
Output: `{ handle, text }[]`, the owner username and caption of the most recent posts under the tag. Deduping is done by Ledo.

### 4. Facebook Ad Library advertisers

Input: `keyword`, `country` (ISO-2, e.g. `US`), `limit` (≈150 ads).
Same filters as now: `active_status=active`, `ad_type=all`, `media_type=all`, `search_type=keyword_unordered`.

Output: one entry per advertiser Page: `{ handle, text }` where `handle` is the page slug
(from `page_profile_uri`) or page id, and `text` = `Ad (<CTA button>): <ad body, 300 chars>`.

Note: the Ad Library has an official API (`ads_archive`), but outside the EU/UK it only
returns political/issue ads, so for US commercial ads we still scrape the web UI.

## Non-functional requirements

- **Throughput:** 1,500 IG profiles/day and 500 FB pages/day sustained, so the current backlog (≈1,600 found) clears in about a week.
- **Latency:** one batch of 20 finishes in < 5 min (the enrich job runs every 20 min; Apify timeout is 300 s).
- **Cost:** under $5/month total, proxies included. Otherwise there's no point leaving Apify.
- **Pacing:** per-session and per-IP rate limits, jitter between requests, configurable in settings like `directDelaySeconds` / `directDailyLimit`.
- **Sessions (if logged-in):** a pool of burner accounts only, never a real business account. Detect checkpoint/challenge/logout, take that session out of rotation and alert via hNotis.
- **Health:** expose block rate. When > 30% of calls fail in an hour, raise the limit error so Ledo backs off instead of burning sessions.
- **Fallback:** keep Apify as a provider option. Settings can switch per operation: `custom` → `apify` without a deploy.
- **Hosting:** fits on the shared Oracle VM (1 vCPU). One headless browser at a time; if it doesn't fit, run it separately and call it over HTTP with a bearer token.
- **Data:** public business data only. No DMs, no personal accounts' private data, no login with credentials anyone else gave us.

## Integration in Ledo (small, do last)

1. Add `"custom"` to `instagramProfiles` / `facebookPages` in [settings.ts](src/lib/settings.ts) and the provider-settings select + validation in [social-settings.ts](src/app/actions/social-settings.ts).
2. In each provider function, add a `custom` branch that calls the service and returns the same map. `profileFromApify` / `pageFromApify` show the exact field mapping.
3. Hashtag and Ad Library sources: replace the `apifyUnavailable()` gate in [discover.ts](src/lib/social/discover.ts) with "the chosen provider is available".
4. Env: `SCRAPER_SERVICE_URL`, `SCRAPER_SERVICE_TOKEN` in `.env` (never committed).

## Acceptance checks

- A fixture test per mapper (raw scraper JSON → `SocialProfile`), like `signals.check.ts`, added to `npm run check`.
- Live smoke run on 20 known handles per platform: ≥ 90% return `followers`, `bio`, `externalUrls`; IG ≥ 90% return ≥ 6 posts with `imageUrl` and `timestamp`; FB ≥ 70% return a phone or email.
- Over 3 days on the VM: enrich job has no 0-success runs caused by blocks, and the `found` backlog goes down every day.
- A deleted/non-existent handle returns `null`; a blocked request leaves the handle out of the map.

## Phasing

1. **v1:** Instagram profiles (biggest volume, biggest spend). FB pages profile fields.
2. **v2:** Facebook Page posts (photos for demo stores, last-post rule).
3. **v3:** hashtag owners + Ad Library. Low spend, so they can stay on Apify the longest.
