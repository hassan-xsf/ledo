# Ledo Chrome extension

A side panel for the team. On any website, Instagram profile or Facebook page it shows one of two things:

- **This business is already a lead.** You see the status and the demo link, a **Copy message** button (the AI draft goes to the clipboard), **Mark sent**, and **Open demo**.
- **This business isn't a lead yet.** A **Recreate** button turns it into a lead. Ledo reads the page, builds the demo, deploys it at `<slug>.kyne.dev`, and shows a spinner with each stage while it works. You can type your own link, or leave it blank to get one automatically.

Interns sign in with their Ledo credentials (`TEAM_USERS`). The extension has an **On/Off** switch. When it's off, it makes no calls and reads no pages. The admin can also switch it off for everyone in Settings.

The extension never sends a message by itself. A person always presses Send in Instagram, Facebook, WhatsApp or email.

## Layout

```
extension/          Chrome MV3 extension (own package.json, Vite + React + TS + Tailwind)
  src/sidepanel/    the UI
  src/background.ts service worker: opens the side panel, watches the active tab, polls builds, notifies
  dist/             build output; load it via chrome://extensions → Load unpacked
src/app/api/ext/    Ledo API the extension calls
src/lib/ext/        server logic (lookup, recreate, draft, sent)
```

## API contract

Base URL: the Ledo server URL entered on the sign-in screen (default `http://localhost:3000`).

- Every call except login sends `Authorization: Bearer <token>`.
- Every response is JSON: either `{ ok: true, ... }` or `{ ok: false, error }`.
- Status codes:
  - `401`: the token is bad or expired. Sign out.
  - `403` with `error: "extension_disabled"`: the admin switched the extension off.

### POST /api/ext/login

Request: `{ user, password }`

Response: `{ ok, token, user, role: "admin" | "intern" }`

The token lasts 1 year. Changing that user's password ends it.

### GET /api/ext/me

Response:

```
{ ok, user, role, enabled: boolean, niches: [{ name, theme }], demoDomain: "kyne.dev" }
```

`niches` lists the niches the builder offers. The Recreate form uses it for its niche dropdown.

### GET /api/ext/lookup?url=<tab url>

Response:

```
{ ok, page: Page, lead: LeadCard | null }

Page = { kind: "website" | "instagram" | "facebook" | "unsupported",
         handle?: string,   // IG username / FB page slug or numeric id
         domain?: string,   // website domain, no www
         name?: string }    // best guess at the business name
```

- **unsupported:** `chrome://` pages, Google, a single IG post or reel, and similar. The panel says "Open the business's profile or website".
- **Matching:**
  - A website matches a website lead with the same domain, or a social lead whose bio links to that domain.
  - An IG or FB page matches a social lead with the same handle, or a website lead whose site links to that profile.

### POST /api/ext/recreate

Request:

```
{ url, kind: "website" | "instagram" | "facebook", niche?: string, slug?: string, snapshot?: Snapshot }
```

| Status | Response | Meaning |
|---|---|---|
| `202` | `{ ok, lead: LeadCard }` | Work has started. Poll `GET /api/ext/leads/:kind/:id` every 3 s until `stage` is `ready` or `failed`. |
| `409` | `{ ok: false, error: "already_a_lead", lead }` | This business is already a lead. |
| `400` | `{ ok: false, error }` | The slug is taken or invalid, the niche isn't offered, or the URL is unusable. |

- **slug:** optional. Use lowercase letters, numbers and hyphens, 3–32 characters. The demo goes live at `https://<slug>.<demoDomain>`. Leave it out to get `<name>-demo`.
- **niche:** optional. It defaults to the first niche offered for that kind of lead.
- **Leads made here** skip the qualify filters, because a person chose them. Do-not-contact entries are still respected.

```
Snapshot = {               // read from the live page DOM by the extension; every field optional
  title, description, siteName, ogImage, favicon, logo,
  images: string[],        // up to 20 absolute URLs of large visible images, biggest first
  colors: string[],        // up to 6 hex colours: theme-color meta, header/button/link backgrounds, most used first
  text: string,            // visible text, first 5000 chars
  emails: string[], phones: string[],
  socials: string[],       // instagram.com / facebook.com / wa.me / tiktok links found on the page
  profile?: {              // IG/FB only: what the profile header shows
    name, bio, followers?: number, avatar
  }
}
```

The snapshot matters most when the site blocks Ledo's own scraper (403s), and on Instagram and Facebook, where it saves paid lookups.

### GET /api/ext/leads/:kind/:id

`kind` is `website` or `social`.

Response: `{ ok, lead: LeadCard }`

### POST /api/ext/leads/:kind/:id/draft

Request: `{ channel?: "instagram" | "messenger" | "whatsapp" | "email", regenerate?: boolean }`

Response: `{ ok, text, channel, subject? }`

- It also claims a social lead for 30 minutes, so no teammate messages the same business.
- It returns `409` while there's no demo yet.

### POST /api/ext/leads/:kind/:id/sent

Request: `{ text, channel }`

Response: `{ ok, lead: LeadCard }`

It logs the message, marks the lead `contacted`, and schedules the follow-up.

### GET /api/ext/queue?tab=ready|mine&q=

Response: `{ ok, items: LeadCard[] }`

| Tab | Contents |
|---|---|
| `ready` | Leads with a demo that nobody has contacted yet, sorted with the ones that have a ready draft first |
| `mine` | Leads this user created with the extension (the last 50), newest first |

`q` filters by name, handle or domain.

```
LeadCard = {
  kind: "website" | "social", id: number,
  name: string, platform?: "instagram" | "facebook", handle?: string, domain?: string,
  url: string,             // profile URL or website: where "Go to lead" opens
  status: string,          // raw Ledo status
  stage: "queued" | "reading" | "building" | "drafting" | "ready" | "contacted" | "replied" | "closed" | "failed" | "rejected",
  stageLabel: string,      // human text for the spinner, e.g. "Reading their website…", "Building the demo…"
  demoUrl: string | null,
  draftReady: boolean,
  channel: string | null,  // suggested channel
  followers: number | null,
  niche: string | null,
  error: string | null,
  claimedBy: string | null,
  contactedAt: string | null, contactedBy: string | null,
  createdAt: string,
}
```
