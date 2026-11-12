# Ledo: handoff (2026-10-30)

Context from the latest working session. Read `CONVERSATION.md` first (original handoff), then this, then `DETAILS.md` (full walkthrough of every page and job) and `TODOS.md`.

Some notes in `CONVERSATION.md` are out of date. This file is newer and wins.

## What changed since CONVERSATION.md

- **`.env` is committed on purpose** (private repo, Hassan wants it on every PC). Don't gitignore it.
- **Everything is live, nothing is mocked:**
  - `BUILDER_MOCK=false`, and `BUILDER_API_URL` points at Kyne Studio (`https://studio.kyne.dev/api/ledo/build`).
  - `AI_MOCK=false` (TheFreeLLM).
  - `OUTREACH_DRY_RUN=false`. Sends are real once the worker runs.
- **Social leads pipeline:**
  - Built and verified: sources, enrich, qualify, build store, draft, and the intern queue on `/social`.
  - Migration `drizzle/0001_social_leads.sql`, run with `scripts/migrate.ts`.
- **Providers:**
  - Every outside service now lives in `src/providers/`: AI, Google Places, Google Maps (Serper/SerpAPI), Apify, search, Instagram, Facebook, hNotis and normalize.
  - Settings → Providers shows the cost and this month's usage of each one, and holds the API keys (stored in the DB, with env as the fallback).
- **SearXNG:**
  - Self-hosted on the Oracle VM (Docker, `127.0.0.1:8888`, nginx on port 80 under a secret path).
  - It's the default search engine. The URL is `SEARXNG_URL` in `.env`.
  - Config: `~/searxng/settings.yml` on the VM (root-owned, edit with sudo, backup `settings.yml.bak`, not in any repo). Enabled engines: brave, google cse, yahoo, yandex, bing, mwmbl, fynd, privacywall, duckduckgo web. Off (CAPTCHA or denied): duckduckgo, qwant, google, gmx. Engine names must match `/config`; unknown names silently fall back to defaults. Upstream engines suspend it for "too many requests", so keep calls spaced.
  - Also a discovery provider (`searxng_web`, `src/providers/web-discovery.ts`): searches the web for business sites. It runs after the Maps providers fail or are paced out. Set `discovery.webFirst` in settings to run it first (no UI toggle yet).
- **Stock photos:** demos use self-hosted photos from `C:\Projects\the-templates\stock\<category>\`, served at `https://studio.kyne.dev/stock/<category>/<id>.jpg` (cached for a year). `serveSite` rewrites old Unsplash URLs in published sites to these.
- **Instagram Graph API (Business Discovery) provider:**
  - The code is done (`graph` option in Settings → Providers).
  - It still needs a token. See TODOS.md.
- **Real builder:**
  - Kyne Studio (`C:\Projects\the-templates`, a Cloudflare worker, not a git repo) has `POST /api/ledo/build` (Bearer `LEDO_KEY`).
  - That call generates the config, copies post photos, and publishes `<slug>.kyne.dev` in one step.
  - Ledo-made sites carry KV metadata `source: 'ledo'`, and it never overwrites any other site.
- **Login page instead of the browser's Basic-auth popup:**
  - `/login` page plus a `ledo_session` cookie.
    - Format: `<user>.<expiryMs>.<hmac>`, signed with HMAC-SHA256 keyed by that user's own password.
    - Lasts 1 year. HttpOnly, SameSite=Lax, and Secure when APP_URL is https.
  - Changing a password, or removing an intern from TEAM_USERS, signs that person out.
  - A Basic `Authorization` header still works for scripts, but `WWW-Authenticate` is never sent, so the browser never pops up.
  - Not signed in: pages redirect to `/login?next=…`, and non-GET requests and `/api/*` get a 401.
  - Interns (TEAM_USERS) can only reach `/social`.
  - Files: `src/lib/session.ts`, `src/middleware.ts`, `src/app/login/{page,actions}.ts(x)`. The dashboard footer has a Sign out button.
  - `ponytail:` there's no login rate limit yet.
- **Dialogs:** all confirms already use `src/components/ui/dialog.tsx`. There are no native `alert`/`confirm`/`prompt` calls anywhere.

## Demo themes (Kyne Studio)

- The theme is picked by `LEDO_THEMES[category][sha(sub) % length]` in `the-templates/src/worker.js`.
- The list is hand-picked. It used to include every theme, which picked some weak ones.
- **Landscaping:** 23 themes. Removed 01, 07, 08, 10, 19, 22 and 25 at Hassan's request as weaker demos. Add new themes only if they're strong demos.
- **Clothing:** 31, 32, 33 (unchanged).
- Deployed version `9bf19545-8dc4-4c7a-ac3e-6d84bbd9fe9a`.
- Because the list got shorter, the modulus changed. Rebuilding an existing lead can now give it a different theme.
- Live demos:
  - **ATX Prestige** (lead 1): was on 25-keystone, rebuilt on 18-coastal. https://atx-prestige-landscaping-demo.kyne.dev (verified, looks good).
  - **Austin Native** (lead 3): 27-atelier, kept.
  - **Haleema** (social store): 33-flaxen, kept.
- How to rebuild one lead: set its status back to `qualified`, then run `npm run job -- build --limit 1`.

## Production (2026-11-12)

- Oracle VM, `~/ledo` (git clone over the `github.com-ledo` deploy key). URL: https://ledo.kyne.dev.
  - Same setup as the other apps on the box: DNS A record `ledo` → `84.13.154.42` (proxied, Full strict), then nginx (`/etc/nginx/sites-available/ledo`) with the wildcard `*.kyne.dev` origin cert (`/etc/nginx/ssl/kyne.dev.{pem,key}`), proxying to `127.0.0.1:3010`.
  - Worker route `ledo.kyne.dev/*` has no script, so Kyne Studio's `*.kyne.dev/*` wildcard skips it. Don't delete that route.
  - Never use `ledo` as a demo slug: it would publish in KV but never be served.
- systemd: `ledo-web` (`next start -p 3010`) and `ledo-worker` (TZ America/Chicago). Run only ONE worker; don't also run `npm run worker` locally.
- `~/ledo.prod.env` overrides the repo `.env`: DATABASE_URL on 127.0.0.1, SEARXNG_URL `http://127.0.0.1:8888`, APP_URL, NODE_ENV.
- Chromium (Playwright) is installed for the contact-form sender.
- Auto-send: Settings → Limits → "Auto-submit contact forms" / "Auto-send emails", both off by default. Off = the worker sends nothing; a person's Send button and the extension's Mark sent still work.
- Redeploy: `ssh ... 'cd ~/ledo && git pull && npm ci && npm run build && npm run db:migrate && sudo systemctl restart ledo-web ledo-worker'` (`db:migrate` needs `set -a; . ~/ledo.prod.env`).
- Logs: `journalctl -u ledo-worker -f`, `journalctl -u ledo-web -f`.

## Commands

```bash
npm run dev                         # dashboard on :3000
npm run worker                      # all cron jobs (NOT running yet)
npm run job -- build --limit 1      # one job by hand
# Kyne Studio (C:\Projects\the-templates)
npx wrangler deploy
node tools/test-worker.mjs
```

The "you don't own a lock" Postgres warnings during job runs are harmless.

## Rules Hassan set (keep following them)

- Use the caveman and ponytail styles in replies and code.
- Never use browser-native popups. Always use in-page modals.
- No Claude/AI attribution in commits, PRs, docs or comments.
- Commit only when asked.
- Keys go in `.env` (committed, private repo). Never paste secrets in chat or put them in other files.
- Apify credits are very limited ($5/month). Prefer free providers.
- The personal Postgres on the Oracle VM is for personal projects only.
- Notifications go through hNotis. Wrap every call so a failure can't crash the caller.
- In the-templates, don't use the Playwright MCP browser (other agents share it). Use `tools/shot.mjs`.

## Open items (Hassan's side)

1. Get an Instagram Graph token and IG user id, then put them in `.env` or Settings → Providers (steps in TODOS.md).
2. Start `npm run worker` so sends go out for real.
3. Email deliverability: decide whether to move cold email off Resend and kyne.dev (separate cheap domain, or Gmail + an app password). See TODOS.md.
5. Optional: rebuild Austin Native or Haleema if a different look is wanted.
