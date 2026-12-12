# Ledo: full reference

Ledo is an automated lead-generation pipeline for a web studio. It finds local
businesses, builds each one a free demo of a redesigned website, and pitches it
to them through their own contact form (or by email).

1. **Discover.** A campaign such as *"landscaping in Austin, TX"* searches Google
   Places for businesses that have a website. The scraper then crawls each site
   for email addresses, a contact form and branding (logo, colours, fonts,
   services, copy).
2. **Build.** The lead's details go to a website-builder API, which deploys a
   demo such as `https://sophora-landscape-demo.kyne.dev`. Builds are async and
   take a couple of minutes. Ledo polls for the result, or the builder calls a
   webhook.
3. **Outreach.** Playwright fills in and submits the lead's contact form with a
   short pitch and the demo link. If there is no usable form, Ledo sends an
   email over SMTP instead.

Each phase runs as a cron job. Every lead, event, message and job run is stored
in Postgres, and a dashboard (Next.js) shows all of it.

---

## Architecture

```mermaid
flowchart LR
  subgraph P1[Phase 1: Discovery]
    D[discover<br/>every 6h] -->|new leads| S[scrape<br/>every 10m]
  end
  subgraph P2[Phase 2: Demo site]
    B[build<br/>every 5m] -->|POST lead details| API[(Website builder API)]
    API -->|webhook| W[/api/webhooks/builder/]
    BP[build-poll<br/>every 2m] -->|GET status| API
  end
  subgraph P3[Phase 3: Outreach]
    O[outreach<br/>every 5m] -->|Playwright| F[Contact form]
    O -->|SMTP fallback| E[Email]
  end
  S --> B
  W --> O
  BP --> O
  DB[(Postgres)]
  P1 -.-> DB
  P2 -.-> DB
  P3 -.-> DB
```

```
            ┌──────────────── worker (node-cron) ─────────────────┐     ┌──── web (Next.js) ─────┐
            │ discover  scrape  build  build-poll  outreach       │     │ dashboard (login)      │
            └───────────────┬─────────────────────────────────────┘     │ /api/cron/* (Bearer)   │
                            │ runJob(): advisory lock + job_runs row    │ /api/webhooks/builder  │
                            ▼                                           │ /api/leads, /api/stats │
                      ┌──────────┐ ◀────────────────────────────────────┤ /u/<token> unsubscribe │
                      │ Postgres │                                      └────────────────────────┘
                      └──────────┘
```

Jobs can run in either of two places, and they never step on each other:

- **The worker** (`npm run worker`) schedules every job with node-cron. This is the recommended setup.
- **HTTP cron** (`/api/cron/<job>`) lets an external scheduler (Vercel Cron, GitHub Actions, cron + curl) trigger the jobs.

Each job takes a Postgres advisory lock, so the same job never runs twice at once, even when both the worker and HTTP cron fire it. Leads are claimed with `FOR UPDATE SKIP LOCKED`, so several workers can share the load.

### Jobs

| Job          | Default schedule | What it does                                                        |
| ------------ | ---------------- | ------------------------------------------------------------------- |
| `discover`   | `0 */6 * * *`    | Phase 1a: search active campaigns for new businesses with websites. |
| `scrape`     | `*/10 * * * *`   | Phase 1b: crawl discovered sites for emails, contact forms, branding. |
| `build`      | `*/5 * * * *`    | Phase 2: send qualified leads to the website builder.               |
| `build-poll` | `*/2 * * * *`    | Phase 2: check pending builds for their demo URL.                   |
| `outreach`   | `*/5 * * * *`    | Phase 3: submit the contact form, or fall back to email. 2 leads at once. |
| `watch`      | `7-59/15 * * * *` | hNotis when sending starts (9:00 Eastern), an alert if it quietly stops, summary when it ends (17:00 Pacific). |
| `retry-failed` | `20 * * * *`   | Put failed leads back on their stage after 1, 2, 4, then every 7 days. |

Schedules are defined in `src/lib/pipeline/registry.ts`. You can switch individual jobs off from the dashboard's Settings page (`jobsEnabled`). Scheduled runs respect that switch; manual runs ignore it.

### Lead lifecycle

The following comes from `src/lib/types.ts`:

```
  discovered ─scrape─▶ qualified ─build─▶ building ─poll/webhook─▶ demo_ready ─outreach─▶ contacted
       │                                                                                    │
       └─▶ disqualified (no email and no form)                     replied / won / lost ◀───┘

Any stage can end in `failed` (retries exhausted; see lead.failedStage).
`paused` and `suppressed` are set by a person or by the suppression list.
```

A failed attempt backs off exponentially (5m, 20m, 80m). After 3 attempts the lead becomes `failed`, and `retry-failed` puts it back on that stage after 1, 2, 4, then every 7 days. Failed is never final. Locks older than 15 minutes are treated as abandoned.

### Tables

| Table               | Purpose                                                                         |
| ------------------- | ------------------------------------------------------------------------------- |
| `campaigns`         | Saved searches (niche + location) that discovery runs repeatedly.               |
| `leads`             | One row per business domain: scrape results, demo URL, outreach state, retries. |
| `lead_events`       | Append-only timeline of everything that happened to a lead.                     |
| `outreach_messages` | Every form submission or email sent or attempted, including dry runs.           |
| `job_runs`          | One row per job execution: trigger, counts, status, error.                      |
| `suppressions`      | Emails and domains that must never be contacted (unsubscribes and manual blocks). |
| `settings`          | Key/value settings: sender profile, templates, limits, job toggles.             |

The schema is in `src/db/schema.ts`. Migrations are in `drizzle/`.

---

## Setup

Requires Node 20 or later (22 LTS recommended) and Docker, or your own Postgres 15+.

```bash
npm i
npx playwright install chromium     # browser for contact-form submission
cp .env.example .env                # then edit it (see below)

docker compose up -d postgres       # Postgres 17 on localhost:5432 (ledo/ledo)
npm run db:migrate                  # apply drizzle/ migrations
npm run db:seed                     # sample campaign + default settings (idempotent)

npm run dev                         # dashboard on http://localhost:3000
npm run worker                      # cron worker (separate terminal)
```

### Environment variables

| Variable | Default | Description |
| --- | --- | --- |
| `DATABASE_URL` | (required) | Postgres connection string. |
| `APP_URL` | `http://localhost:3000` | Public base URL. Used for unsubscribe links and the builder callback URL. |
| `CRON_SECRET` | (empty) | Bearer token for `/api/cron/*` and the REST API. Also signs unsubscribe tokens. **Set it.** |
| `ADMIN_USER` / `ADMIN_PASSWORD` | `admin` / (empty) | Dashboard login on `/login` (30-day cookie; a Basic auth header also works for scripts). If the password is empty, the dashboard is **open** (a warning is logged). |
| `GOOGLE_PLACES_API_KEY` | (empty) | Google Places API (New) key for discovery. |
| `SCRAPER_USER_AGENT` | LedoBot UA | User agent the scraper sends. |
| `SCRAPER_TIMEOUT_MS` / `SCRAPER_MAX_PAGES` | `15000` / `6` | Per-page timeout and pages crawled per site. |
| `BUILDER_API_URL` | (empty) | Builder endpoint that receives `POST` requests with lead details. |
| `BUILDER_API_KEY` | (empty) | Sent as `Authorization: Bearer …` to the builder. |
| `BUILDER_STATUS_URL` | (empty) | Optional status endpoint for polling async builds. `{jobId}` is substituted. |
| `BUILDER_WEBHOOK_SECRET` | (empty) | Shared secret the builder sends back to `/api/webhooks/builder`. If empty, the webhook is disabled. |
| `DEMO_BASE_DOMAIN` | `kyne.dev` | Demo sites live at `https://<slug>.<DEMO_BASE_DOMAIN>`. |
| `BUILDER_MOCK` | `false` | `true` uses a fake builder that returns `https://<slug>.<domain>` instantly. Use it for testing. |
| `OUTREACH_DRY_RUN` | **`true`** | `true` fills forms and renders emails but **never submits or sends**. |
| `SMTP_HOST` / `SMTP_PORT` / `SMTP_SECURE` / `SMTP_USER` / `SMTP_PASS` | (empty) / `587` / `false` | SMTP for the email fallback. |
| `MAIL_FROM` | `Hassan from Kyne.dev <hello@kyne.dev>` | From address. |
| `MAILBOXES` | (empty) | Gmail accounts for outreach email: `a@gmail.com:app password,b@gmail.com:app password`. When set, emails rotate across them (From and Reply-To = that Gmail, display name from `MAIL_FROM`; prefix an entry with `James=` to send that account as James, which also swaps MAIL_FROM's first name in the subject and text) instead of `SMTP_HOST`, and the `inbox` job reads each one over IMAP for replies and bounces. |
| `SMTP_DAILY_CAP` | `0` | With `MAILBOXES` set, emails per UTC day that still go over `SMTP_HOST`; the Gmails get the rest of `dailyEmailCap`. Each send goes to whichever has used less of its share, and each sender keeps a gap of 150 min / its cap between emails (40/day = ~4 min, 15/day = 10 min), so a day's emails go out over ~2.5 hours. A person's manual send skips the gap. `0` = all via Gmail. |
| `PLAYWRIGHT_HEADLESS` | `true` | Set to `false` to watch the browser fill forms locally. |
| `AI_MOCK` | **`true`** | Use the built-in mock instead of the in-house model. Set to `false` once `AI_BASE_URL` is filled. |
| `AI_BASE_URL` | (empty) | OpenAI-compatible base URL, e.g. `http://ai.internal:8000/v1`. Ledo calls `{AI_BASE_URL}/chat/completions`. |
| `AI_API_KEY` / `AI_MODEL` | (empty) / `default` | Sent as `Authorization: Bearer …` and as `model`. |
| `AI_TIMEOUT_MS` / `AI_MAX_CONCURRENCY` | `60000` / `2` | Per-request timeout, and parallel requests per process. |
| `TZ` | system | Timezone for the worker's cron schedules **and the outreach send window**. |
| `WORKER_JOBS` | all | Comma-separated jobs this worker runs, e.g. `scrape,build`. |
| `CRON_<JOB>_SCHEDULE` | registry | Overrides a schedule, e.g. `CRON_BUILD_POLL_SCHEDULE="*/1 * * * *"`. |
| `WORKER_SHUTDOWN_TIMEOUT_MS` | `120000` | How long the worker waits for running jobs on SIGTERM. |

---

## Running jobs

### Worker

```bash
npm run worker                         # schedule every job; prints a schedule table
WORKER_JOBS=scrape,build npm run worker
npm run worker -- --once build-poll    # run one job now and exit
npm run worker -- --help
```

The worker logs one line per run:

```
2026-10-29T17:10:00.412Z [scrape] success run=#41 processed=10 ok=9 failed=1 3.8s
2026-10-29T17:15:00.087Z [outreach] success run=#42 processed=0 ok=0 failed=0 0.1s | Outside send window (9:00-17:00)
```

Runs never overlap. A tick that fires while the previous run is still going gets skipped and logged. On SIGINT or SIGTERM, the worker:

1. stops scheduling new runs,
2. waits for in-flight jobs (up to `WORKER_SHUTDOWN_TIMEOUT_MS`),
3. closes the Playwright browser and the database pool, then exits.

A second signal forces it to exit immediately.

### One-off from the CLI

```bash
npm run job -- scrape --lead 12 --limit 5
npm run job -- discover --campaign 1
npm run job -- all                     # every job once, in pipeline order
```

The command prints the outcome as JSON and exits non-zero if the job errored. CLI runs use the `manual` trigger, so they run even when a job is switched off in Settings.

---

## HTTP API

| Route | Auth | Purpose |
| --- | --- | --- |
| `GET\|POST /api/cron/:job` | Bearer `CRON_SECRET` | Run one job. Query: `limit`, `leadId`, `campaignId`. |
| `GET\|POST /api/cron/all` | Bearer `CRON_SECRET` | Run all jobs in pipeline order. |
| `POST /api/webhooks/builder` | `x-ledo-secret` (or Bearer) = `BUILDER_WEBHOOK_SECRET` | The builder reports a finished build. |
| `GET /api/health` | public | DB ping plus the latest run of each job (status and counts only). |
| `GET /api/leads` | Bearer `CRON_SECRET` or admin Basic | List leads. |
| `GET /api/leads/:id` | Bearer `CRON_SECRET` or admin Basic | A lead with its events and outreach messages. |
| `POST /api/leads` | Bearer `CRON_SECRET` or admin Basic | Add leads manually. |
| `GET /api/stats` | Bearer `CRON_SECRET` or admin Basic | Lead counts by status, plus today's sends. |
| `POST /api/unsubscribe/:token` | signed token | RFC 8058 one-click unsubscribe. |
| `GET /u/:token` | signed token | Unsubscribe page. |

Everything else, including the dashboard and its server actions, sits behind the `/login` session (or a Basic auth header) in `src/middleware.ts`.

Secrets are compared in constant time. If `CRON_SECRET` is empty, the cron routes return `503` and refuse to run.

### Cron routes

```bash
export LEDO=http://localhost:3000 SECRET=change-me

curl -H "Authorization: Bearer $SECRET" "$LEDO/api/cron/scrape?limit=5"
curl -X POST -H "Authorization: Bearer $SECRET" "$LEDO/api/cron/outreach?leadId=12"
curl -H "Authorization: Bearer $SECRET" "$LEDO/api/cron/all"
```

```json
{ "ok": true, "job": "scrape", "runId": 41, "status": "success", "processed": 5, "succeeded": 5, "failed": 0 }
```

`status` is one of `success`, `partial`, `error` or `skipped` (the job is already running, or it's switched off). The HTTP status is `500` only for `error`.

Requests with `user-agent: vercel-cron/…`, or with `?trigger=cron`, are recorded as scheduled `cron` runs, so the Settings on/off switches apply to them. All other requests count as ad-hoc `api` runs. Routes set `maxDuration = 300`.

### Health

```bash
curl $LEDO/api/health
# { "ok": true, "db": "ok", "time": "…", "jobs": { "scrape": { "status": "success", "startedAt": "…", … } } }
```

The route returns `503` when the database is unreachable.

### Leads and stats

```bash
# List: status (comma-separated), campaignId, q (name/domain/email), limit (≤200, default 50), offset
curl -H "Authorization: Bearer $SECRET" "$LEDO/api/leads?status=demo_ready,contacted&q=landscape&limit=20"

curl -H "Authorization: Bearer $SECRET" "$LEDO/api/leads/12"

# Create one lead, an array, or { "leads": [...] } (max 500)
curl -X POST -H "Authorization: Bearer $SECRET" -H "Content-Type: application/json" "$LEDO/api/leads" -d '{
  "businessName": "Sophora Landscape",
  "websiteUrl": "sophoralandscape.com",
  "campaignId": 1,
  "phone": "+1 512 555 0100",
  "emails": ["hello@sophoralandscape.com"]
}'
# 201 { "ok": true, "created": [{ "id": 57, "domain": "sophoralandscape.com", … }], "skipped": [] }

curl -H "Authorization: Bearer $SECRET" "$LEDO/api/stats"
# { "ok": true, "leads": { "total": 120, "byStatus": { … } },
#   "today": { "sent": 12, "failed": 1, "skipped": 3, "byChannel": { "form": 9, "email": 3 }, "dryRun": 12, "dailyCap": 40 },
#   "activeCampaigns": 2 }
```

Manual leads start as `discovered` with `source: "manual"`, so the next `scrape` run picks them up. The API dedupes by normalised domain (`https://www.Foo.com/x` becomes `foo.com`) against the database and within the request. Duplicates appear under `skipped` with a reason.

### Unsubscribe

Every outreach email includes `{{unsubscribeUrl}}`, which points to `APP_URL/u/<leadId>.<hmac>` and is also sent as the `List-Unsubscribe` header. The page asks for confirmation. Confirming:

- adds the lead's primary email and every other email found for it to `suppressions`,
- optionally adds the whole domain. If the lead has no emails, the domain is always added,
- moves the lead to `suppressed` and records the change on its timeline.

One-click unsubscribe (RFC 8058) is handled at `POST /api/unsubscribe/<token>`. A plain `POST` to `/u/<token>` (not a server action) is rewritten to that endpoint, so the existing `List-Unsubscribe` URL works for one-click as well. To have mail clients show the one-click button, the email must also carry the header `List-Unsubscribe-Post: List-Unsubscribe=One-Click`.

---

## Builder API contract

Phase 2 talks to any website builder that implements this contract. It is defined in `src/lib/builder/client.ts`, and `BUILDER_MOCK=true` stands in for it during testing.

### 1. Ledo requests a build

`POST BUILDER_API_URL` with `Content-Type: application/json` and `Authorization: Bearer <BUILDER_API_KEY>`. The request times out after 30s.

```json
{
  "leadId": 42,
  "slug": "sophora-landscape-demo",
  "subdomain": "sophora-landscape-demo",
  "host": "sophora-landscape-demo.kyne.dev",
  "expectedUrl": "https://sophora-landscape-demo.kyne.dev",
  "businessName": "Sophora Landscape & Design",
  "niche": "landscaping",
  "websiteUrl": "https://sophoralandscape.com",
  "domain": "sophoralandscape.com",
  "contact": {
    "email": "hello@sophoralandscape.com",
    "emails": ["hello@sophoralandscape.com"],
    "phone": "+1 512 555 0100",
    "address": "123 Main St, Austin, TX 78701"
  },
  "rating": 4.8,
  "reviewCount": 112,
  "branding": {
    "title": "…", "tagline": "…", "description": "…",
    "logoUrl": "…", "faviconUrl": "…",
    "colors": ["#2f5d3a", "#f4efe6"], "fonts": ["Lora", "Inter"],
    "services": ["Landscape design", "Irrigation"], "images": ["…"],
    "socials": { "instagram": "…" }, "textSample": "…"
  },
  "callbackUrl": "https://ledo.example.com/api/webhooks/builder",
  "callbackSecretHeader": "x-ledo-secret",
  "callbackSecret": "<BUILDER_WEBHOOK_SECRET>"
}
```

Slugs are DNS-safe and unique across leads (`-2`, `-3`… are appended on collision). A retried build keeps the slug it was first given. `callbackSecret` is omitted when no secret is configured.

### 2. The builder responds

| Situation | Response |
| --- | --- |
| Site already live (sync) | `200 { "status": "ready", "url": "https://…", "jobId": "…" }` |
| Build in progress (async) | `202 { "status": "pending", "jobId": "abc123" }` |
| Rejected | non-2xx, or `{ "status": "failed", "error": "why" }` |

Ledo parses the response leniently:

- **Envelopes:** the object can be wrapped in `data`, `result`, `build` or `job`.
- **Demo URL:** any of `url`, `demoUrl`, `demo_url`, `siteUrl`, `previewUrl`, `deploymentUrl`, `liveUrl`.
- **Job id:** any of `jobId`, `job_id`, `buildId`, `taskId`, `id`.
- **Status:** read from `status`, `state` or `buildStatus`.
  - Ready: `ready`, `done`, `complete(d)`, `success`, `succeeded`, `live`, `deployed`, `published`, `finished` or `ok`.
  - Failed: `failed`, `error`, `cancelled`, `aborted`, `rejected` or `timeout`.
  - Pending: any other status.
- **No status:** a URL means ready (unless the HTTP status is 202), and no URL means pending. A plain-text body containing a URL also counts as ready.
- **Ready with no URL:** Ledo uses `expectedUrl`.
- **Pending with no job id:** the slug is used as the job id.

### 3. Ledo learns the result of an async build

There are two ways. Either is enough, and both can be used.

- **Polling.** `build-poll` calls `GET BUILDER_STATUS_URL` every 2 minutes, with `{jobId}` substituted and the same bearer auth. The response shape is the same as above.
- **Webhook.** The builder calls back:

```bash
curl -X POST "$LEDO/api/webhooks/builder" \
  -H "x-ledo-secret: $BUILDER_WEBHOOK_SECRET" -H "Content-Type: application/json" \
  -d '{ "jobId": "abc123", "leadId": 42, "status": "ready", "url": "https://sophora-landscape-demo.kyne.dev" }'

# failure:
#   { "jobId": "abc123", "leadId": 42, "status": "failed", "error": "why" }
```

The webhook uses the same lenient parser:

- `id` is accepted for `jobId`, and `demoUrl` for `url`.
- `completed`, `success` and `done` mean ready; `error` means failed.
- `leadId` may be a number or a numeric string.
- An in-progress status (e.g. `building`) is acknowledged with `202` and ignored.

At least one of `jobId` and `leadId` is required. The lead is matched by `jobId` first. A `leadId` whose stored job id differs is treated as stale and ignored.

| Response | Meaning |
| --- | --- |
| `200 { ok: true, leadId, message }` | Handled. `message` is e.g. "Marked demo_ready", "Already ready", "Failure recorded". |
| `404` | No matching lead. |
| `401` / `400` | Bad secret / bad payload. |
| `503` | The webhook is disabled because `BUILDER_WEBHOOK_SECRET` is empty. |

**Demo views.** Kyne Studio posts `{ "event": "viewed", "slug", "host", "ip", "city", "asOrganization", "userAgent", …, "likelyBot", "botReason" }` (same auth, no `kind`) each time a demo page is opened. The lead (or social lead) is matched by demo slug and a `demo_viewed` event is stored with all visitor data. A real view (not a bot, scanner or `self`) sends an hNotis push, at most one per lead per 6 hours (`src/lib/builder/views.ts`).

A failed build sends the lead back to `qualified`, so it is retried with backoff (3 attempts). A build still pending after 60 minutes counts as failed.

---

## In-house AI

Ledo uses the self-hosted model in two places, both in `src/lib/ai.ts` plus the prompts next to where they're used. Each AI step is optional: if the model is off, slow or returns something unusable, the rule-based result is kept, so no job ever fails because of the AI.

| Where | When it's called | Fallback |
| --- | --- | --- |
| **Finding contact pages** (`scraper/ai-assist.ts`) | The crawl found no captcha-free form. The model picks up to 2 unvisited links worth trying. | Pages the crawler already chose |
| **Choosing a form** | More than one captcha-free form was found. | Highest rule-based score |
| **Labelling fields** | The chosen form has fields the rules marked `unknown`. Only those fields are sent. | Field stays `unknown` (filled only if required) |
| **Writing outreach** (`outreach/ai-copy.ts`) | Once per lead per outreach run; one call writes both the email and the form message. | The templates in Settings |

Every AI draft is checked before use: the demo URL and your WhatsApp number or email must appear, no `[placeholders]` may remain, and it has to fit the length limit. A draft that fails goes out as the template instead, and the reason is logged on the lead's timeline. `outreach_messages.generated_by` records `ai` or `template` for every message. Unsubscribe lines are always added by Ledo, never by the model.

Settings → AI has switches for both uses, the tone, and extra instructions for the prompt.

**Connecting the real model:** set `AI_MOCK=false`, `AI_BASE_URL`, `AI_API_KEY` and `AI_MODEL`. Any server with the OpenAI chat-completions API works (vLLM, Ollama, llama.cpp, LM Studio, TGI). If the model server doesn't support `response_format: {type: "json_object"}`, it's usually ignored; Ledo also pulls JSON out of fenced or chatty replies and retries once with the validation error.

---

## Safety

- **Dry run by default.** `OUTREACH_DRY_RUN=true` fills forms (taking a screenshot to `screenshots/`) and renders emails, but never submits or sends. Messages are still recorded with `dry_run = true`. Set it to `false` only when you are ready to send.
- **Daily cap.** At most `limits.dailyOutreachCap` messages (default 40) go out per UTC day, across both channels.
- **Send window.** Outreach only runs between `sendWindowStartHour` and `sendWindowEndHour` (default 9 to 17), in the worker's `TZ`.
- **Suppression list.** Before contacting anyone, Ledo checks every email, email domain and site domain against `suppressions`. Unsubscribes add to the list automatically, and you can add entries by hand from the dashboard.
- **Unsubscribe.** Every email carries a signed unsubscribe link and `List-Unsubscribe` header. Contact-form messages are short and don't include one; replying to them works.
- **Captchas are skipped, not solved.** A form with reCAPTCHA, hCaptcha, Turnstile and the like is never submitted. Ledo falls back to email if it has one. A lead whose only way in is a captcha form is disqualified at the scrape stage, so no demo is built for it.
- **One lead per domain**, and the same job never runs twice at once (advisory locks).

---

## Production safety nets

| What | Where | Catches |
| --- | --- | --- |
| Watchdog | `worker/index.ts` | A job running over `WORKER_JOB_MAX_MINUTES` (30): hNotis alert, worker exits, systemd restarts it. |
| Error streaks | `worker/index.ts` | A job failing 3 runs in a row: alert, and again when it recovers. |
| Crash | `worker/index.ts` | Uncaught exception: alert and exit (systemd `Restart=always`). |
| Separate lock pool | `src/db/index.ts` | Job locks hold their own connections, so many jobs at once can't starve queries. |
| Query timeouts | `src/db/index.ts` | `statement_timeout` / `idle_in_transaction_session_timeout` 2 min. |
| `watch` job | `src/lib/pipeline/watch.ts` | Start notice at 9:00 Eastern; nothing sent for 90 min during 11-17 Chicago with leads due; summary (sent, failed, handed off) at 17:00 Pacific. |
| Uptime | `.github/workflows/uptime.yml` | Every 15 min from GitHub: `/api/health` not 200 (VM down, DB down, worker idle 15 min). Secret `HNOTIS_PASSWORD`. |
| Safe deploy | `scripts/deploy.sh` | Pull, install, `npm run check`, build, migrate; restarts only if all pass, then checks health. |
| Backups | `scripts/backup.sh` (VM crontab 03:15) | Nightly `pg_dump` to `~/backups`, 14 days kept; old screenshots pruned. Alerts if the dump fails. |

Deploy: `ssh ubuntu@<your-server> 'bash ~/ledo/scripts/deploy.sh'`. Restore: `gunzip -c ~/backups/ledo-<date>.sql.gz | psql "$DATABASE_URL"`.

## Deployment

### Docker Compose on a VPS (recommended)

```bash
cp .env.example .env    # set CRON_SECRET, ADMIN_PASSWORD, BUILDER_*, SMTP_*, APP_URL, TZ
docker compose up -d --build
docker compose logs -f worker
```

The stack has four services:

| Service | What it runs |
| --- | --- |
| `postgres` | Postgres 17 with a `pgdata` volume. Bound to 127.0.0.1:5432. |
| `migrate` | One-shot `npx drizzle-kit migrate`. Runs before web and worker start. |
| `web` | Next.js standalone server (`node server.js`) on port 3000. Put a TLS reverse proxy (Caddy, nginx) in front. |
| `worker` | The cron worker (`npx tsx worker/index.ts`), given a 150s stop grace period so running jobs can finish. |

Both app images are built from `mcr.microsoft.com/playwright:v1.64.1-noble`, which has Node and Chromium matching the `playwright` package. When you upgrade Playwright, bump `PLAYWRIGHT_VERSION` in the `Dockerfile` to match. Every service reads `.env`, and compose overrides `DATABASE_URL` to point at its own Postgres. Form screenshots are kept in the `screenshots` volume.

Use a single worker, or several with different `WORKER_JOBS`. The web app needs no cron of its own.

### Vercel (alternative, limited)

`vercel.json` registers Vercel Cron entries for each `/api/cron/<job>` using the registry schedules. Set `CRON_SECRET` in the project: Vercel Cron then sends `Authorization: Bearer $CRON_SECRET` automatically. Its `vercel-cron` user agent is recognised, so these count as scheduled runs. There are caveats:

- **Hobby plan crons can run at most once a day.** The `*/2`, `*/5`, `*/10` and `*/15` schedules need a Pro plan; on Hobby, the deployment fails or you have to loosen the schedules.
- **Contact-form submission needs a real browser.** Playwright and Chromium don't run in Vercel serverless functions. Run the `outreach` job on the worker (Docker or any VPS), e.g. `WORKER_JOBS=outreach`. Alternatively, keep `vercel.json` for the other jobs and remove `outreach` from it.
- Functions are capped at `maxDuration = 300` seconds, so keep batch sizes small.
- You need a hosted Postgres (Neon, Supabase and so on). Run `npm run db:migrate` against it yourself.

### Anything else

Any scheduler can drive Ledo through the HTTP routes, for example a crontab line like:

```
*/10 * * * * curl -fsS -H "Authorization: Bearer $CRON_SECRET" https://ledo.example.com/api/cron/scrape
```

---

## Social leads (Instagram and Facebook)

Sellers who run their business from an Instagram account or Facebook Page with
no real website. The demo is a store built from their own posts, and an intern
sends the message by hand from the **Social leads** queue.

Only public, logged-out data is used, through providers. No Instagram or
Facebook login is ever used, least of all the account the intern sends from.

```
found ─enrich─▶ enriched ─qualify─▶ qualified ─build─▶ demo_ready ─draft─▶ ready ─intern─▶ contacted ─▶ replied / won / lost
  └────────────── rejected (reason stored) ◀──┘                                  └─▶ skipped (reason feeds the AI)
```

| Job | Default | What it does |
| --- | --- | --- |
| `social-discover` | `15 */3 * * *` | Runs each active source (Settings → Social leads): search-engine queries (`site:instagram.com "DM to order" "Lahore"`), hashtags, Ad Library advertisers with a message button, or the tags and commenters of supplier / big niche accounts. |
| `social-enrich` | `*/20 * * * *` | Public profile: followers, bio links, WhatsApp, business email/phone, recent posts and comments. Search-snippet follower counts pre-filter for free first. |
| `social-qualify` | `*/10 * * * *` | Rules (followers, no real website, posted in N days, pain score) then the AI pass (real seller, niche, market, language, products and prices). Qualified leads add their lookalikes. |
| `social-build` | `*/5 * * * *` | Asks the builder for a `social_store` demo (payload adds handle, products, posts) and polls pending builds. Webhook: `/api/webhooks/builder?kind=social`, which also accepts `videoUrl` and `{ "status": "viewed" }`. |
| `social-draft` | `*/5 * * * *` | Picks the channel (WhatsApp if a number is advertised, Messenger for an active Page, Instagram DM otherwise) and writes the draft. |

**Intern workflow** (`/social`): opening, editing or copying a row claims it for
`claimMinutes`, so two people never message the same seller. *Open WhatsApp*
opens `wa.me/<number>?text=…` (Messenger `m.me/<page>`, DM `ig.me/m/<handle>`).
*Mark sent* stores the final text and schedules a follow-up (day 3 by default).
*Skip* asks for a reason. *Got reply* logs it with a category, and *interested*
pings Hassan through hNotis. *Email instead* uses SMTP when the account shows a
business email.

Interns sign in with `TEAM_USERS="ali:pass,sara:pass"` and only see `/social`.

**Providers** live in `src/providers/` and are listed with costs and this
month's usage in Settings → Providers. Keys can be saved there or set in env.
Every Apify run's cost is logged and jobs stop at `apifyMonthlyBudgetUsd`.

**Schedules** for every job can be edited in Settings → Schedules. The worker
reloads them every minute.

## Project layout

```
src/app/(dashboard)/     dashboard UI (login required)
src/providers/           every third-party service: AI, Google Places, Apify, search engines, Instagram, Facebook, hNotis
src/lib/social/          social leads: discover, enrich, qualify, build, draft (signals.check.ts = self-check)
src/app/api/             cron, webhook, health, REST and one-click unsubscribe routes
src/app/api/_lib/        shared auth, HTTP and unsubscribe helpers
src/app/u/[token]/       public unsubscribe page and server action
src/middleware.ts        login for everything except machine and public routes
src/db/                  Drizzle schema and client
src/lib/pipeline/        job registry, runJob, lead state helpers
src/lib/discovery|scraper|builder|outreach/   the three phases
worker/index.ts          node-cron worker
scripts/run-job.ts       run a job from the CLI
scripts/seed.ts          sample campaign and default settings
drizzle/                 SQL migrations (npm run db:generate after schema changes)
```
