# Ledo: how everything works

Ledo finds small businesses with a weak or missing website, builds each one a free demo site, and pitches them the demo. It runs as two separate pipelines that share one dashboard, one database and one worker.

## 1. The two pipelines

**A. Website leads**: businesses on Google Maps that already have a website (e.g. landscapers in Austin).

```
discovered → qualified → building → demo_ready → contacted → replied / won / lost
     └→ disqualified (no email or usable contact form)
```

Everything here is automatic, including sending: Ledo fills in the business's own contact form, or emails them.

**B. Social leads**: Instagram/Facebook sellers with no real website (e.g. clothing stores in Pakistan).

```
found → enriched → qualified → building → demo_ready → ready → contacted → replied / won / lost
  └→ rejected                                      skipped ←┘ (a person skips it)
```

Everything is automatic up to `ready`. After that a person (you or an intern) sends the message by hand from their phone or browser. Ledo never DMs anyone itself, which keeps your accounts from getting banned.

Either pipeline can also end in `failed`. A job retries a lead 3 times, waiting 5 min, then 20 min, before it gives up. Website leads can also be `paused` (by you) or `suppressed` (on the do-not-contact list).

## 2. The cron jobs (10 of them)

The **worker** (`npm run worker`) is a separate long-running process that runs these jobs on their schedules. The dashboard only shows things and lets you trigger jobs; it doesn't run them on a timer.

| Job | Default schedule | What it does |
|---|---|---|
| **discover** | every 6h | Takes the 5 active campaigns that waited longest and searches Google Maps for "niche in location", up to 10 result pages each. Saves businesses that have a website, skipping known or do-not-contact ones. When fewer than 10 campaigns are active, the AI first adds 10 new niche + city campaigns (it sees past campaigns and how each niche performed). A campaign turns itself off once all its result pages are read. |
| **scrape** | every 10 min | Crawls each new site, 2 at a time. Pulls out emails, the contact form (its fields, and whether it has a captcha), the logo, colours, services, images and phone. If there's an email or a form without a captcha → `qualified`. Otherwise → `disqualified`. AI can label unclear form fields and find the contact page. |
| **build** | every 5 min | Sends each qualified lead's branding to Kyne Studio (`studio.kyne.dev/api/ledo/build`). The demo goes live at `<name>-demo.kyne.dev`. |
| **build-poll** | every 2 min | Checks builds still pending. A build pending for more than 60 min is marked failed. Kyne can also report back sooner through a webhook. |
| **outreach** | every 5 min | Contacts `demo_ready` leads, 2 at a time. Sends on every channel it has: the contact form (a headless browser fills it in and takes a screenshot) and the email, both when both exist. Up to 40 businesses a day, paced across 09:00–17:00 with random gaps. Checks the do-not-contact list before every send. AI writes the message, and the template is the fallback. |
| **social-discover** | every 3h at :15 | Each social source finds new accounts. There are 4 source types: **search** (web search for IG/FB posts), **hashtag**, **ad_library** (Facebook advertisers), and **accounts** (people who comment on a supplier's posts). Each run moves on to the next keyword, so calls are spread out. |
| **social-enrich** | every 20 min | Fetches the public profile: followers, bio, bio links, WhatsApp number, last 10 posts and their comments. Accounts whose follower count is clearly outside the allowed range (from the search snippet) are rejected first, so no paid lookups are wasted on them. |
| **social-qualify** | every 10 min | Free rules first: not private, 2k–2M followers (advertisers skip the minimum: they already pay for marketing), posted recently, and a **pain score** above the threshold. Having a website does not reject a lead (volume first: we build them a new one). The pain score counts comments like "price?", "how to order", "available?". Then an AI pass checks it's a real seller in the right niche and lists their products. Each qualified account also adds up to 20 **lookalikes** (accounts it tags or collabs with). |
| **social-build** | every 5 min | Asks Kyne Studio for a store demo built from the seller's own posts and products (clothing themes 31–33). Then checks builds that are still pending. |
| **social-draft** | every 5 min | Picks the channel: WhatsApp if a number was found, Messenger for FB pages, otherwise an Instagram DM, with email as the last resort. Writes the message (AI, under 70 words, with the demo link) → `ready`. The lead then appears in the intern queue. |

Ways to run a job:
- automatically on its schedule (worker)
- **Run now** on the Jobs page
- the run buttons on a single lead
- the command line: `npm run job -- build --limit 1`
- the HTTP endpoints `/api/cron/<job>` and `/api/cron/all`, which suit an external cron service

## 3. Pages

### Sign in (`/login`)

Username and password. There are two roles:
- **Admin** (ADMIN_USER / ADMIN_PASSWORD): sees everything.
- **Interns** (TEAM_USERS=`name:pass,…`): can only see `/social`. Any other page sends them back there.

The session Lasts 1 year. Changing someone's password signs them out.

### Overview (`/`)

- **4 stat cards:**
  - new leads today, compared with yesterday
  - demos built today
  - messages sent / daily cap, split into form and email
  - failures: leads that failed, plus job errors
- **Pipeline funnel:** how many leads reached each stage, and the conversion between stages. Links underneath go to the failed, disqualified, paused, suppressed and lost leads.
- **New leads per day:** chart of the last 14 days.
- **Job health:** each job's last run, next run, and activity over the last 24h.
- **Recent activity:** the latest 15 events across all leads.

### Campaigns (`/campaigns`), website leads only

A campaign is one saved search that the discover job runs.

- **Table:**
  - name and query
  - Active toggle
  - per-run limit
  - total found
  - a coloured bar of leads by status (click a status to filter the leads)
  - last run
  - actions: **Run discovery now**, Edit, Delete
- **Form fields:**
  - Name
  - Niche (e.g. landscaping)
  - Location (e.g. Austin, TX)
  - optional exact search query (overrides "niche in location")
  - Max new leads per run

### Leads (`/leads`)

- **Status tabs** with counts.
- **Filter bar:** search, campaign, "has email/form", sorting.
- **Table** with checkboxes for **bulk actions** (retry, pause and so on).
- **Export CSV**: exports whatever the current filter shows.
- **Import CSV** (bottom of the page): you can add businesses yourself. Duplicates are skipped by domain. Imported leads start as `discovered` and go through scraping like any other lead.

### Lead detail (`/leads/<id>`)

- **Header:** name, status, domain, "a job is working on this lead right now" when a job has it locked.
- **Red error box:** the last error, the attempt count, and when the next retry is.
- **Run for this lead:** Run scrape / Run build / Check build / Run outreach. The button for its current stage is highlighted. A manual outreach run ignores the send window and the daily cap.
- **Status:** Pause/Resume, Retry, mark Replied / Won / Lost.
- **Danger zone:** Suppress (adds the domain to the do-not-contact list), Delete.
- **Panels:**
  - Business: address, phone, campaign
  - Emails found
  - Notes
  - Demo link
  - Contact form found: fields and captcha
  - Branding: logo, colours, images
  - Timeline: every event
  - Messages: every send attempt, with its full text

### Outreach (`/outreach`), website leads

- **Today vs daily cap:** progress bar and how many are left today.
- Forms and emails sent today.
- **Log of every send attempt:**
  - business and lead status
  - channel (form or email)
  - sent / failed / skipped
  - recipient
  - subject (click to see the full body and the screenshot path)
  - Live or Dry run
  - whether AI or the template wrote it
- **Filters:** channel, live vs dry run, search.

### Social leads (`/social`), the intern workspace

Header: **Today X / 40 sent**, and how many you sent yourself.

Tabs:
- **To send:** leads at `ready`. Each row shows:
  - the account, followers and bio
  - the pain score, with example buyer comments
  - the products the AI found
  - a link to the store demo
  - the editable draft message

  Buttons:
  - **Open WhatsApp/DM**: claims the lead, so teammates don't see it for 30 min, and opens the chat
  - **Copy message**
  - **Mark sent**: saves the text you actually sent
  - **Skip**: opens a dialog asking for a reason (not a seller, has a website, private, wrong niche, can't message). These reasons are fed back to the AI so it learns what to filter out.
- **Follow-ups due:** no reply 3 days after the message. The follow-up template is used, and there's at most 1 follow-up.
- **Waiting reply:** leads that have been messaged, showing what was sent.
- **Replied:** use **Got reply** to log their message and a category, then mark Won or Lost.
- **All leads** (admin only):
  - every social lead, with status, followers, pain score, channel, source, and why it was rejected
  - an expandable timeline per lead
  - **Qualify again** on rejected, skipped or failed leads
  - **Add accounts by hand**: paste handles or links, and they go through the pipeline

### Jobs (`/jobs`)

- **One card per job:**
  - an on/off toggle (off means the worker skips it, but you can still run it by hand)
  - the schedule in plain English
  - next run, last run, last success
  - runs, items and errors over the last 24h
  - **Run now**
- **Run history:** every run, with trigger (cron, manual or API), status, processed/OK/failed counts, duration, and the message or error. Filter by job or by status.

### Settings (`/settings`): 4 tabs

**General** (website leads):
- **Sender profile:** name, company, email, WhatsApp, website, phone. Used in templates and to fill in contact forms.
- **AI:** whether AI writes each message, whether AI helps with forms, tone, extra instructions. A badge shows which AI is in use.
- **Email template** and **Contact form template:**
  - placeholders like `{{businessName}}` and `{{demoUrl}}`
  - a live preview filled with sample data
  - the form version has no unsubscribe link
- **Limits:**
  - daily cap (40)
  - batch sizes: scrape 10, build 5, outreach 5
  - send window 9–17
  - prefer form over email
- **Suppression list:** emails or domains that are never contacted. A domain blocks every address at it.
- **Test email:** always sends for real. Use it to check that the SMTP login works.

**Social leads:**
- **Sources:** each has a name, type, platform, country/city, niche, keywords or accounts, and max new accounts per run. The table shows leads, qualified and contacted counts per source, plus last run and any error. Row actions: run, pause, edit, delete.
- **Qualification and pace:** all the thresholds from the qualify job, plus:
  - daily send target
  - follow-up days
  - claim expiry
  - batch sizes
  - default dial code (92, so a bio number like 0300… becomes 92300…)
- **Messages:** draft templates for WhatsApp, Instagram, Messenger, email and follow-up.

**Providers:**
- A table of every outside service, with its cost, whether it's set up (Ready / Not set), and this month's calls and $ spent.
- **Which provider does what:**
  - search engine: SearXNG by default, falling back to DuckDuckGo, Serper, SerpAPI or Brave
  - Instagram profiles: Graph API (free) / direct / Apify (paid)
  - Facebook pages
  - budgets, e.g. Apify stops at $4.50/month
- **API keys:** stored in the database, with env variables as the fallback. The worker picks up changes without a restart.

**Schedules:** an on/off switch and a cron expression for each job. The worker checks for changes every minute, so no restart is needed. Clear a field to go back to the default.

### Unsubscribe (`/u/<token>`), public

This is the link at the bottom of every outreach email. It has one button, plus an optional "also block every address at this domain" checkbox, and puts the lead on the do-not-contact list.

### Chrome extension (`extension/`)

A side panel for the team, described in full in `EXTENSION.md`.
- **On any website, Instagram profile or Facebook page,** it shows whether that business is already a lead: status, demo link, **Copy message** (the AI draft, copied to the clipboard) and **Mark sent**.
- **If it isn't a lead,** **Recreate** reads the page, builds the demo at `<link>.kyne.dev` (your own link, or one made automatically) and drafts the message. It takes about 1–2 minutes and shows a spinner with each step.
- **Waiting or rejected leads** can be recreated too: a person picking a business skips the filters.
- **Sign-in:** interns use their TEAM_USERS login.
- **Switching it off:** the panel has its own On/Off switch, and Settings → Chrome extension turns it off for everyone.
- **Install:** `cd extension && npm install && npm run build`, then go to chrome://extensions → Load unpacked → `extension/dist`.

## 4. Outside pieces

- **Kyne Studio** (`C:\Projects\the-templates`, Cloudflare worker): builds and hosts every demo at `*.kyne.dev`. It has 19 landscaping themes and 3 clothing themes.
- **SearXNG** on the Oracle VM: free web search for social-discover.
- **Google Places / Serper / SerpAPI:** Maps search for discover.
- **Apify / Instagram Graph / direct fetch:** profile data for social-enrich.
- **AI:** TheFreeLLM endpoint, with a mock mode when it's off.
- **SMTP:** outreach email.
- **hNotis:** push notifications to Hassan.

## 5. What's not live yet

- **The worker isn't running**, so nothing happens on schedule. Start it with `npm run worker`.
- **Instagram Graph token:** steps are in `TODOS.md`.
- **Cold email domain:** sending through Resend on kyne.dev risks the Resend account getting suspended and kyne.dev's email reputation. Options are in `TODOS.md`.
