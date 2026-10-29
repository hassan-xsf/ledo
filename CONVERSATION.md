# Ledo: project handoff

Context for continuing work on Ledo from another machine. Read this first, then the README.

## What Ledo is

An automated lead-generation platform for Kyne.dev (Hassan). The homepage doesn't matter yet; functionality comes first.

1. **Phase 1: Discover and scrape.** Find businesses in a niche (e.g. landscapers in Austin) through Google Places. Crawl each website for emails, a contact form and branding. A lead with an email or a usable form is `qualified`. A lead whose only contact path is a captcha form is `disqualified`.
2. **Phase 2: Build a demo.** Send the lead's details and branding to Hassan's existing website-builder API. It returns a demo URL such as `sophorra-landscape-demo.kyne.dev`, either straight away or later through polling or a webhook.
3. **Phase 3: Outreach.** Fill in the lead's contact form with Playwright. If that isn't possible, fall back to email. The message reads roughly: "Hey, Hassan here from Kyne.dev … here's the demo website link … WhatsApp or email me."

Everything is tracked in tables: leads, every status change, outreach messages and job runs. Multiple cron jobs run the pipeline. The dashboard is dark with Geist fonts.

## User preferences and decisions

- Build a proper full project, not Artifacts or mockups. Using several agents in parallel is fine.
- **In-house AI:**
  - Self-hosted and free to use, but keep calls sensible.
  - It's mocked in `src/lib/ai.ts` until Hassan shares credentials.
  - The client assumes an OpenAI-compatible `/chat/completions` API. If theirs differs, adapt `ai.ts`.
- **Postgres:** Hassan will supply the connection URL later. Don't ask for it again and don't guess local passwords.
- **Git:** never add a Claude co-author trailer, and never mention Claude, Anthropic or AI assistance in commits, PRs or code comments.
- **Repo:** `.env` is committed on purpose. It's a private repo and Hassan wants everything on the other PC.

## Stack

- **App:**
  - Next.js 15.5 (App Router), React 19, TypeScript 5.9.
  - TypeScript is pinned at 5.9 because TS 7 breaks Next 15.
  - Tailwind 3.4.
- **Data and validation:** Drizzle ORM 0.45 with postgres-js, plus drizzle-kit, and zod v4.
- **Scraping and outreach:** cheerio for scraping, Playwright 1.64.1 (Chromium) for form filling, nodemailer for email.
- **Jobs:** node-cron worker, run through `tsx`.

## Layout

| Path | What |
|---|---|
| `src/db/schema.ts` | Tables: campaigns, leads, lead_events, outreach_messages, job_runs, suppressions, settings |
| `src/lib/env.ts` | zod-validated env |
| `src/lib/settings.ts` | DB-backed settings (sender, templates, limits, jobsEnabled, ai) |
| `src/lib/pipeline/` | Lead claiming, locking, retries, and the job registry and runner |
| `src/lib/discovery/` | Google Places search and CSV import |
| `src/lib/scraper/` | Crawl, robots, emails, forms, branding, AI assist |
| `src/lib/builder/` | Builder API client, build and poll jobs, webhook handler |
| `src/lib/outreach/` | Templates, AI copy, email, Playwright form filling |
| `src/lib/ai.ts` | In-house AI client (mock, live or off), `askJson` and `askText` |
| `src/app/(dashboard)/` | Pages: overview, leads, lead detail, campaigns, jobs, outreach, settings |
| `src/app/api/` | Cron triggers, builder webhook, health, leads, stats, unsubscribe |
| `worker/index.ts` | Cron worker (`npm run worker`) |
| `scripts/` | `run-job.ts` (one job manually) and `seed.ts` |
| `drizzle/0000_init.sql` | Initial migration |

## How it works

- **Lead lifecycle:**
  - `discovered → qualified/disqualified → building → demo_ready → contacted → replied/won/lost`.
  - Plus `failed` (with `failedStage`), `paused` and `suppressed`.
- **Jobs:**

  | Job | Schedule |
  |---|---|
  | discover | `0 */6 * * *` |
  | scrape | `*/10 * * * *` |
  | build | `*/5 * * * *` |
  | build-poll | `*/2 * * * *` |
  | outreach | `*/15 * * * *` |

  They run from the worker, or over HTTP at `POST /api/cron/<job>` with `Authorization: Bearer CRON_SECRET`.
- **Concurrency:**
  - Leads are claimed with `FOR UPDATE SKIP LOCKED`, and claims expire after 15 minutes.
  - A Postgres advisory lock per job stops the same job overlapping itself.
  - Failed leads are retried after 5, 20 and 80 minutes, 3 attempts at most.
- **Safety:**
  - `OUTREACH_DRY_RUN=true` by default.
  - At most 40 messages a day, sent only between 9:00 and 17:00.
  - A suppression list, and one-click unsubscribe headers on every email.
  - Captcha forms are skipped, never solved.
- **AI usage:**
  - Phase 1 uses it to pick extra pages to check when no form is found, label unclear form fields, and choose between several forms.
  - Phase 3 writes the email and the form message in one call per lead.
  - Every AI draft is checked: the demo URL and sender contact must be there, with no placeholders and within length limits. If a check fails, the settings template is used instead.
  - The `generatedBy` column records `ai` or `template`.
- **Raw SQL dates:** inside raw `sql` templates, pass ISO strings with `::timestamptz`, never JS `Date` objects. postgres-js crashes on them.

## Status (2026-10-29)

**Done and verified:**
- `tsc` and `next build` both pass.
- The pipeline passed an end-to-end test on a throwaway Postgres with 3 real Austin landscapers:
  - Grassworks and The Grass Patch were qualified, got mock demos, and were contacted by form in dry run with AI-written copy.
  - Austin Landscape Pros was disqualified because its only form has a captcha.
- **Bug found in that test and fixed:** the "Job Site Address" field was being filled with the website URL. The fix is in `inferRole` in `src/lib/outreach/form.ts`.

**Known limits:**
- **Embedded forms:** HubSpot, JotForm and Wix forms aren't detected, so those leads fall back to email.
- **Unreliable confirmations:** when a form gives no clear confirmation, the lead is emailed as well, so it may occasionally be contacted twice.
- **Shutdown:** the worker's clean shutdown on stop is untested on Windows.

## Still needed from Hassan

1. **Postgres URL:**
   - Put it in `.env` as `DATABASE_URL`.
   - Then run `npm run db:migrate`, `npm run db:seed` and an end-to-end test.
2. **AI credentials:** set `AI_MOCK=false`, `AI_BASE_URL`, `AI_API_KEY` and `AI_MODEL`, then verify.
3. **Google Places:** `GOOGLE_PLACES_API_KEY` with Places API (New) enabled.
4. **Builder API:** `BUILDER_API_URL` and `BUILDER_API_KEY`, then set `BUILDER_MOCK=false`. The contract is in the README.
5. **Email:** SMTP credentials.
6. **Settings page:** replace the real WhatsApp number (placeholder `+00 000 000 0000`).
7. **Secrets:** change `CRON_SECRET`, `ADMIN_PASSWORD` and `BUILDER_WEBHOOK_SECRET` from `change-me`.
8. Only after all of that, set `OUTREACH_DRY_RUN=false`.

## Setting up on a new PC

```bash
git clone https://github.com/hassan-xsf/ledo.git && cd ledo
npm install
npx playwright install chromium
# set DATABASE_URL in .env
npm run db:migrate && npm run db:seed
npm run dev        # dashboard on :3000
npm run worker     # cron jobs (separate terminal)
npm run job -- scrape --limit 5   # run one job manually
```

Or use `docker compose up`, which starts Postgres, the web app and the worker.
