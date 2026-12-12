<br>
<p align="center">
  <img src=".github/logo.svg" alt="Ledo logo" width="110" />
</p>

<h2 align="center">Ledo</h2>
<p align="center">A lead-generation bot for a small web studio</p>
<p align="center">It finds local businesses, works out how to reach them, writes the pitch and sends it, then tracks every reply.</p>

<br />

## Version 0.1

Running in production on a single small VPS. The Chrome extension is at 0.2.0.

```mermaid
flowchart LR
  D[Discover<br/>Google Places, web search] --> S[Scrape<br/>emails, contact form, branding]
  S --> B[Build demo<br/>website builder API]
  B --> O[Outreach<br/>fill their contact form or email]
  O --> I[Inbox<br/>replies and bounces]
  SD[Social discover<br/>Instagram, Facebook] --> SQ[Enrich and qualify] --> SB[Store demo] --> SDR[Draft] --> X[Team sends from<br/>the extension]
```

### Features
* Finds businesses by niche and city ("landscaping in Austin, TX") through Google Places and web search.
* Crawls each site for email addresses, a contact form, and the brand's logo, colours, fonts and services.
* Sends the lead's details to a website builder, which deploys a free demo of a redesigned site for them.
* Fills in and submits the business's own contact form with Playwright, or emails them when there is no usable form.
* Rotates outreach email across several Gmail accounts and reads each inbox over IMAP, so replies move the lead along and bounces drop the address.
* A second pipeline for sellers who run their business from Instagram or Facebook with no website. Their messages are drafted for a person to send.
* A Chrome side-panel extension for the team: the social queue, captcha forms the bot can't send, and "recreate this website" for any business page you're on.
* Two offer modes. "Websites" builds a demo per lead. "Products" pitches the studio's own tools instead, A/B tests two pitches, and tracks who opened the link.
* AI writes the openers and helps the scraper pick contact pages and label form fields. Every AI step has a rule-based fallback, so a bad or missing model never stops a job.
* A dashboard for campaigns, leads, outreach, job runs, stats and settings.

### Tech stack
1. Next.js 15 (App Router) with React 19.
2. TypeScript.
3. Drizzle ORM with PostgreSQL.
4. Playwright (Chromium) for filling contact forms.
5. node-cron for the worker, nodemailer and imapflow for email.
6. Tailwind CSS.
7. Vite and React for the Chrome extension.
8. Any OpenAI-compatible chat model for the AI parts.

### Things I learned in this project
1. Running many cron jobs safely: Postgres advisory locks so a job never runs twice at once, and `FOR UPDATE SKIP LOCKED` so several workers can share leads.
2. Filling arbitrary contact forms on websites I've never seen, and knowing when to give up (captchas get skipped or handed to a person, never solved).
3. Email deliverability: send windows, daily caps, unsubscribe links, suppression lists, MX checks, and telling a real bounce from a delay notice.
4. Using an LLM where it fails often, with validation on every draft and a fallback for every call.
5. Keeping a long-running worker alive on a tiny VM with watchdogs, health checks, alerts and nightly backups.

# Introduction
I built Ledo to get clients for my web studio without spending my days on cold outreach. The first version did one thing: find a business with a weak website, build them a better one as a free demo, and send them the link through their own contact form. It grew from there into a social pipeline, a team extension and a products mode, but the core loop is still the same. Every lead, event, message and job run is stored in Postgres, so the dashboard can show exactly what happened to anyone it contacted.

## How it works

### Website leads
| Job | Runs | What it does |
| --- | --- | --- |
| `discover` | every 6h | Searches each active campaign for new businesses that have a website. |
| `scrape` | every 10m | Crawls each site for emails, a contact form and branding. |
| `build` / `build-poll` | every 5m / 2m | Asks the website builder for a demo and waits for its URL (or a webhook). |
| `outreach` | every 5m | Submits the contact form, or sends an email. |
| `inbox` | every 10m | Reads the outreach Gmails for replies and bounces. |

A lead moves `discovered → qualified → building → demo_ready → contacted → replied / won / lost`. Any step can fail; failed leads retry after 1, 2, 4 and then every 7 days, so failure is never final.

### Social leads
Instagram and Facebook sellers are found from search queries, hashtags, the Ad Library and the tags and commenters of big accounts in a niche (`social-discover`). Ledo then reads their public profile (`social-enrich`), keeps the real sellers with no website (`social-qualify`), builds a store demo from their posts (`social-build`) and writes a message for the right channel: WhatsApp, Messenger or an Instagram DM (`social-draft`). A person sends it from the dashboard or the extension. Ledo never logs in to Instagram or Facebook.

### Background jobs
`retry-failed` puts failed leads back in line. `watch` sends a push notification when sending starts, and a summary when the day ends.

### Safety
Outreach runs in dry-run mode until you turn it off. There is a daily cap, a send window in the lead's time zone, no sending on Sundays, a suppression list checked before every message, and an unsubscribe link in every email. One lead per domain.

### Dashboard
| Page | What's there |
| --- | --- |
| Campaigns | Saved searches that discovery runs again and again. |
| Leads | Every business, its status and a timeline of everything that happened to it. |
| Outreach | Every form submission and email, including dry runs. |
| Social | The social queue for the team. |
| Campaign | A/B results and who opened the link (products mode). |
| Jobs | Each job's runs, with on/off switches and a run-now button. |
| Stats | Sends per channel today and a day-by-day history, per team member. |
| Settings | Sender profile, message templates, limits, schedules, AI, providers and API keys. |

## Project layout

- **src/app/(dashboard)/**: the dashboard pages
- **src/app/api/**: cron, webhook, health, leads/stats REST, extension and unsubscribe routes
- **src/lib/**: the pipelines (`discovery`, `scraper`, `builder`, `outreach`, `inbox`, `social`) and the job registry in `pipeline/`
- **src/providers/**: every outside service (AI, Google Places, search, Instagram, Facebook, notifications)
- **src/db/**: Drizzle schema and client
- **worker/**: the cron worker
- **extension/**: the Chrome extension
- **scripts/**: migrate, seed, run a job, deploy, backup, one-off cleanups
- **drizzle/**: SQL migrations

The full reference (every environment variable, the HTTP API, the builder API contract, deployment options) is in [REFERENCE.md](REFERENCE.md). [DETAILS.md](DETAILS.md) walks through every page and job, and [EXTENSION.md](EXTENSION.md) covers the extension.

## Installation

1. **Clone the repository:**

    ```bash
    git clone https://github.com/hassan-xsf/ledo.git
    cd ledo
    ```

2. **Install dependencies and the browser:**

    ```bash
    npm install
    npx playwright install chromium
    ```

3. **Set up environment variables:**

    Copy `.env.example` to `.env` and fill it in. The ones you need to start:

    ```env
    DATABASE_URL=postgres://ledo:ledo@localhost:5432/ledo
    APP_URL=http://localhost:3000
    CRON_SECRET=xxxxx
    ADMIN_USER=admin
    ADMIN_PASSWORD=xxxxx
    GOOGLE_PLACES_API_KEY=xxxxx
    OUTREACH_DRY_RUN=true
    BUILDER_MOCK=true
    AI_MOCK=true
    ```

    Leave `OUTREACH_DRY_RUN=true` until you're ready to send for real. The two mock flags let you run everything without a builder or a model.

4. **Database:**

    ```bash
    docker compose up -d postgres   # or use your own Postgres 15+
    npm run db:migrate
    npm run db:seed                 # sample campaign and default settings
    ```

5. **Run it:**

    ```bash
    npm run dev       # dashboard on http://localhost:3000
    npm run worker    # cron worker, in a second terminal
    ```

    To run one job by hand: `npm run job -- scrape --limit 5`. To run the whole stack in Docker: `docker compose up -d --build`.

6. **Extension (optional):**

    ```bash
    cd extension && npm install && npm run build
    ```

    Then open `chrome://extensions`, turn on Developer mode, click **Load unpacked** and pick `extension/dist`.

## How to contribute

1. **Fork the repository**: click "Fork" at the top right of the repository page.

2. **Create a feature branch**:

    ```bash
    git checkout -b feat/your-feature
    ```

3. **Make your changes**, then run `npm run check` and `npm run typecheck`.

4. **Commit your changes**:

    ```bash
    git commit -m 'Add new feature'
    ```

5. **Push to the branch**:

    ```bash
    git push origin feat/your-feature
    ```

6. **Open a pull request** on GitHub.
