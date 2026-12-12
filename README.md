<br>
<p align="center">
  <img src=".github/logo.svg" alt="Ledo logo" width="110" />
</p>

<h2 align="center">Ledo</h2>
<p align="center">A lead-generation bot for a small web studio</p>
<p align="center">It finds local businesses, sends them a pitch and tracks who replies.</p>

<br />

## Screenshots

<p align="center"><img src="docs/images/overview.png" alt="Overview: today's numbers and the pipeline funnel" width="100%"></p>
<p align="center"><img src="docs/images/leads.png" alt="Website leads and where each one is" width="100%"></p>
<p align="center"><img src="docs/images/social.png" alt="Social leads queue with drafted messages" width="100%"></p>
<p align="center"><img src="docs/images/jobs.png" alt="Cron jobs with schedules and last runs" width="100%"></p>

## How it works

```mermaid
flowchart LR
  A[Find businesses] --> B[Scrape their site] --> C[Build a demo] --> D[Send the pitch] --> E[Track replies]
```

1. Searches Google for businesses by niche and city, like "landscaping in Austin".
2. Reads each website for an email, a contact form and its branding.
3. Builds the business a free demo of a better website.
4. Fills in their contact form with the demo link, or emails them.
5. Watches the inbox, so replies and bounces update the lead.

It also finds Instagram and Facebook sellers with no website and drafts a message for a person to send. Everything shows up in a dashboard.

### Tech stack
Next.js, TypeScript, PostgreSQL with Drizzle, Playwright, Tailwind, and a Chrome extension built with Vite.

### Things I learned
1. Running cron jobs that never step on each other.
2. Filling in contact forms on websites I've never seen.
3. Sending cold email without landing in spam.

## Setup

You need Node 20 or newer, and PostgreSQL 15+ (or Docker to run one). For finding businesses you also need a Google Places API key.

**1. Install**

```bash
git clone https://github.com/hassan-xsf/ledo.git
cd ledo
npm install
npx playwright install chromium   # the browser that fills contact forms
```

**2. Configure**

Copy `.env.example` to `.env`. To get started you only need these:

```env
DATABASE_URL=postgres://ledo:ledo@localhost:5432/ledo
ADMIN_USER=admin
ADMIN_PASSWORD=pick-a-password     # dashboard login
CRON_SECRET=any-long-random-string
GOOGLE_PLACES_API_KEY=your-key
OUTREACH_DRY_RUN=true              # fill forms and render emails, but send nothing
BUILDER_MOCK=true                  # fake demo sites, no builder needed
AI_MOCK=true                       # templates instead of a model
```

Everything else in `.env.example` is optional and has a comment next to it.

**3. Database**

```bash
docker compose up -d postgres   # skip if you have your own Postgres
npm run db:migrate
npm run db:seed                 # a sample campaign and default settings
```

**4. Run**

```bash
npm run dev       # dashboard on http://localhost:3000
npm run worker    # the background jobs, in a second terminal
```

Sign in with `ADMIN_USER` and `ADMIN_PASSWORD`. Add a campaign (a niche and a city) on the Campaigns page, and the worker takes it from there. You can also run a single job by hand, for example `npm run job -- discover`.

**5. Going live**

When the dry runs look right:

- Set `OUTREACH_DRY_RUN=false`.
- For email, add `SMTP_*` or a list of Gmail accounts in `MAILBOXES`. With Gmail, the `inbox` job also picks up replies and bounces.
- For real demo sites, point `BUILDER_API_URL` at your website builder and set `BUILDER_MOCK=false`.
- For AI-written messages, set `AI_BASE_URL` and `AI_MODEL` (any OpenAI-compatible server) and `AI_MOCK=false`.
- Sender name, message templates, daily limits and send hours are in Settings.

To run everything on a server, `docker compose up -d --build` starts Postgres, the dashboard and the worker together.

**Chrome extension (optional)**

```bash
cd extension && npm install && npm run build
```

Open `chrome://extensions`, turn on Developer mode, click **Load unpacked** and pick `extension/dist`. Sign in with your Ledo URL and login.
