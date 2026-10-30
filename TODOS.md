# TODOs

## Email deliverability

Already fine: SPF, DKIM and DMARC on kyne.dev; plain-text emails; List-Unsubscribe
header; contact forms tried before email; sends spread out (5 every 15 min, 9:00-17:00).

- [ ] **Move cold email off Resend + kyne.dev.** Resend's acceptable-use policy bans
      unsolicited email (risk: account suspended), and spam complaints would hurt
      kyne.dev itself (the Zoho mailbox hello@kyne.dev, future customer mail).
  - Best: a separate cheap domain just for outreach (e.g. trykyne.com, kyne.site, ~$1-2/yr).
  - Free: a new Gmail account + app password. Only `.env` changes:
    `SMTP_HOST=smtp.gmail.com`, `SMTP_PORT=587`, `SMTP_USER=<gmail>`, `SMTP_PASS=<app password>`.
  - Keep Resend for transactional mail only (receipts, notifications).
- [ ] **Separate daily email cap with automatic warm-up.** `dailyOutreachCap` (40) counts
      forms and emails together. Add an email-only cap: start 5/day, +5 each week,
      up to a ceiling. (`src/lib/outreach/index.ts` + settings)
- [ ] **Get replies.** Every email ends with a question ("Want me to send the full version?").
      Replies are the strongest inbox signal.
- [ ] **Keep bounces under 2%.** Only email addresses actually found on the business's
      site; never guessed `info@` addresses.
- [ ] **Content rules for drafts (AI prompt + templates):** business name in subject,
      one link only (the demo), no "FREE"/"guarantee"/ALL CAPS/"!!", under ~100 words.
- [ ] **Test before going live:** send to mail-tester.com (free, 3 tests/day), aim for 9+/10.
- [ ] Later, once volume is steady: raise DMARC from `p=none` to `p=quarantine`.

## Instagram Graph API (Business Discovery), free profiles instead of Apify

Code is done (`graph` in Settings → Providers → Instagram profiles). Needs a token:

- [ ] Switch an Instagram account you own to **Business** or **Creator** and link it to a Facebook Page.
- [ ] developers.facebook.com → Create app (type Business) → add the Instagram product.
- [ ] Graph API Explorer → that app → permissions `instagram_basic`, `pages_show_list`,
      `pages_read_engagement`, `business_management` → Generate token.
- [ ] Make it long-lived (60 days):
      `GET /oauth/access_token?grant_type=fb_exchange_token&client_id=APP_ID&client_secret=APP_SECRET&fb_exchange_token=TOKEN`
- [ ] Your IG id: `GET /me/accounts?fields=instagram_business_account` → `instagram_business_account.id`.
- [ ] Put `IG_GRAPH_TOKEN` and `IG_GRAPH_USER_ID` in `.env` (or Settings → Providers), then pick "Instagram Graph API".
- [ ] Personal (non-business) accounts can't be looked up; they're rejected as not found.

## Website builder (Kyne Studio)

Live: `BUILDER_API_URL=https://studio.kyne.dev/api/ledo/build` (code in `C:\Projects\the-templates`, see its CLAUDE.md).
Themes exist for landscaping (map leads) and clothing (social stores) only; other niches fail the build with a clear reason.

- [ ] More niches need new theme categories in Kyne Studio.
- [ ] Social store photos go to products by position; match captions to products if sellers notice.

## SearXNG (Oracle VM)

Running: Docker container `searxng` (127.0.0.1:8888, auto-restarts), config at
`~/searxng/settings.yml`, exposed by nginx (`/etc/nginx/sites-available/searxng`)
on port 80 under a secret path. URL lives in `.env` as `SEARXNG_URL`.

- [ ] Move to HTTPS: add Cloudflare A record `search.ihassn.com` → 84.13.154.42 (proxied)
      + an origin cert, then switch the nginx block to 443 and update `SEARXNG_URL`.
      (The Cloudflare token in the-free-llm has no DNS access for ihassn.com.)
- [ ] When Ledo itself runs on the VM, point `SEARXNG_URL` at `http://127.0.0.1:8888`.
