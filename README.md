<br>
<p align="center">
  <img src=".github/logo.svg" alt="Ledo logo" width="110" />
</p>

<h2 align="center">Ledo</h2>
<p align="center">A lead-generation bot for a small web studio</p>
<p align="center">It finds local businesses, sends them a pitch and tracks who replies.</p>

<br />

## Screenshots

<p align="center">
  <img src="docs/images/overview.png" alt="Overview: today's numbers and the pipeline funnel" width="49%">
  <img src="docs/images/leads.png" alt="Website leads and where each one is" width="49%">
</p>
<p align="center">
  <img src="docs/images/social.png" alt="Social leads queue with drafted messages" width="49%">
  <img src="docs/images/jobs.png" alt="Cron jobs with schedules and last runs" width="49%">
</p>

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

## Installation

```bash
git clone https://github.com/hassan-xsf/ledo.git
cd ledo
npm install
npx playwright install chromium
cp .env.example .env        # fill in DATABASE_URL and ADMIN_PASSWORD
docker compose up -d postgres
npm run db:migrate
npm run db:seed
npm run dev                 # dashboard on http://localhost:3000
npm run worker              # background jobs, in a second terminal
```

Nothing gets sent until you set `OUTREACH_DRY_RUN=false`.
