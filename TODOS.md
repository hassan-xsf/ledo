# TODOs


## Captcha and failed forms: hand them to a person in the extension

Done in code (2026-11-13): new lead status `handoff`, the extension's **Forms** tab, and Go / Fill / Mark sent /
Can't send it (see EXTENSION.md). These now go to `handoff` instead of `failed`: leads whose form has a captcha,
and leads whose form kept failing (after 3 tries). The scraper now qualifies leads whose only contact is a captcha form.

- [ ] Deploy: `npm run db:migrate` (0002: `leads.claimed_by/claimed_at`, `outreach_messages.sent_by`), restart web +
      worker, rebuild the extension (`cd extension && npm run build`) and reload it for the team.
- [ ] Old leads: failed outreach leads that still have a form, and captcha-only leads disqualified at scrape, aren't
      moved automatically. SQL to move the failed ones:
      `update leads set status='handoff', failed_stage=null where status='failed' and failed_stage='outreach' and contact_form is not null and demo_url is not null;`

## Outreach throughput: 1000 leads/day

Now (2026-11-13) it does at most ~20 leads/hour (~160/day). The limits:

| Limit | Where | Now |
|---|---|---|
| Random 1-4 min wait between leads | `src/lib/outreach/index.ts:100` | ~2.5 min/lead, so 5 leads take ~10-12 min |
| Run schedule / batch | `outreach` in `src/lib/pipeline/registry.ts`, `outreachBatch` | every 15 min, 5 leads |
| One lead at a time | `runOutreachJob` loop | a form takes ~30-45 s (page load, typing, up to 15 s waiting for confirmation) |
| Email cap | `dailyEmailCap` | 20/day |
| Send window | `sendWindowStartHour`/`EndHour` | 9-17 in the lead's timezone (8 h) |

Math: 1000 in an 8 h window = ~2 leads/min, one every ~30 s. One browser doing forms one after
another can't keep up, so it needs parallel sends as well as bigger numbers.

- [x] **Drop the wait for form-only leads.** (done 2026-11-13: emails keep a 20-40 s gap in `deliverEmail`) Each form goes to a different site, so it protects nothing.
      Keep a short gap (~20-40 s) only between emails.
- [x] **Schedule every 5 min, `outreachBatch` ~12** (done 2026-11-13: 10, since 2 run at once) (96 runs × ~11 = ~1000). `pacedCap` already spreads the
      daily cap across the window. The advisory lock skips a run if the last one is still going.
- [x] **3-4 forms in parallel** (done 2026-11-13: `FORM_CONCURRENCY = 2`; watch the VM CPU) (separate browser contexts on the shared browser) so a batch of 12 fits in 5 min.
      Check the VM can take it (1 vCPU on the Oracle box; Chromium is the heavy part).
- [x] **`dailyOutreachCap`** is already 1000.
- [ ] **Widen the send window** if needed (e.g. 8-18 = 10 h) so it's ~1.7/min instead of ~2.
- [ ] **Email can't do 1000/day from one mailbox.** Cold email is ~30-50/day per warmed mailbox, so 1000
      would need ~20-30 mailboxes over a few outreach domains (rotate the sender per send). Until then, forms
      carry the volume and email stays low (see "Email deliverability").
- [ ] **Supply:** 600 `demo_ready` = under one day at 1000/day. Scrape/build batches (`scrapeBatch` 10,
      `buildBatch` 5) and discovery need to produce ~1000 demos/day to keep this up.

## Email deliverability

- [x] **Gmail mailboxes (2026-11-13):** `MAILBOXES` in `.env` sends outreach from a rotation of Gmail accounts and the
      `inbox` job reads their replies/bounces over IMAP (Zoho free has no IMAP). New Gmails: keep `dailyEmailCap`
      at ~10 per account at first and raise it slowly.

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
- [x] Ledo runs on the VM and uses `http://127.0.0.1:8888` (HTTPS item above no longer needed).
- [ ] SearXNG config is not in any repo; keep `~/searxng/settings.yml` backed up (see NEW_CONVERSATION.md for the engine list).
