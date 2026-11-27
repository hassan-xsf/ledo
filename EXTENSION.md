# Ledo Chrome extension

A side panel for the team. On any website, Instagram profile or Facebook page it shows one of two things:

- **This business is already a lead.** You see the status and the demo link, a **Copy message** button (the AI draft goes to the clipboard), **Mark sent**, and **Open demo**.
- **This business isn't a lead yet.** A **Recreate** button turns it into a lead. Ledo reads the page, builds the demo, deploys it at `<slug>.kyne.dev`, and shows a spinner with each stage while it works. You can type your own link, or leave it blank to get one automatically.

Interns sign in with their Ledo credentials (`TEAM_USERS`). The extension has an **On/Off** switch. When it's off, it makes no calls and reads no pages. The admin can also switch it off for everyone in Settings.

The extension never sends a message by itself. A person always presses Send in Instagram, Facebook, WhatsApp, email or the business's contact form.

**One-press DM (Instagram, Facebook Messenger).** In the Queue (or Mine), clicking a ready Instagram lead on the Instagram DM channel, or a Facebook lead on Messenger, gets the draft (which claims the lead), opens their profile or page in the current tab, clicks **Message**, and types the draft into the chat box. The draft is also copied to the clipboard. **This page** has the same flow as **Open chat**, and keeps showing that lead while the tab is inside the chat. The person checks it and presses Send. A send is detected when the chat box empties and the message's opening shows up in the thread. Clearing the box by hand doesn't count. The page then tells the service worker, which calls `POST /api/ext/leads/social/:id/sent` with the text actually sent, pushes the updated lead to the panel (so it shows as contacted at once), and shows a notification. The listener stops after one send or 30 minutes. **Mark sent** is always visible: without a draft open, it records the stored draft. Code: `extension/src/dm.ts`.

**Viewed tab.** Leads who opened their demo but haven't replied, with a **Warm lead** box (how often and when they opened it, how we first reached them, the best move). The draft is a curated AI follow-up (`src/lib/outreach/viewers.ts`) that never says we saw them open it. Website leads get a new app: **Open WhatsApp** (WhatsApp Web with the message typed in; if WhatsApp Web says the number is invalid, the panel says they are not on WhatsApp and switches the channel to Instagram or Messenger: `whatsAppState` in ThisPage.tsx), their Instagram (one-press DM), or **Open Messenger** on their Facebook page (text copied). After Mark sent (or a detected Instagram send) the lead leaves the tab (`viewer_follow_up` event). Facebook viewers get a private message, never a second public comment.

**Autopilot.** In Queue and Viewed, **Autopilot** opens the first lead, and after each recorded send (detected or Mark sent) waits 4-9 s and opens the next one on the same tab and filter. A person still presses every Send. It stops when the list is empty, on **Stop**, or after 25 sends (bursts of DMs to strangers trip Instagram's limits).

**Forms tab.** The bot never solves captchas. A website lead whose contact form has a captcha, or whose form the bot kept failing to send, moves to status `handoff` instead of `failed` (only when the form is its last channel: a lead with an email gets the email). The Forms tab lists these leads. **Start** (or clicking one) opens its contact page, and the form fills itself (sender profile and AI draft; retried for forms that render late; never touches the captcha, never presses Send). The person solves the captcha and presses the site's Send. A watcher in the page (`watchFormSent` in `extension/src/fill.ts`) spots the send (new thank-you text, the form disappearing, or the page navigating away after Send), and the panel shows **Looks sent. Marking sent in 4s… [Not sent]**. It then records Mark sent and opens the next form by itself. Mark sent, Skip and Can't send it all open the next form too, so a run never goes back to the tab. **This page** also has **Go to form** (opens the form page and fills it), **Fill again**, the editable message, **Mark sent**, and **Can't send it** (marks the lead failed with a reason). Opening a lead claims it for 30 minutes so two people don't send the same form. Sends made by hand count toward `dailyOutreachCap`. When the cap is reached, the tab shows nothing until the next day.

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

Request: `{ text, channel, subject? }`. `channel` can also be `"form"` (website leads only).

Response: `{ ok, lead: LeadCard }`

It logs the message, marks the lead `contacted`, and schedules the follow-up. On a website lead, a `form` or `email` send is also logged in `outreach_messages` (with `sent_by`), so it counts toward the daily cap.

### POST /api/ext/leads/website/:id/form

Claims a `handoff` lead for this user (for `claimMinutes`, default 30) and returns what **Fill** types in.

Response: `{ ok, form: ContactForm, values: { name, firstName, lastName, email, phone, company, website, subject, message, zip? } }`

It returns `409` when someone else holds the lead or it's no longer `handoff`.

### POST /api/ext/leads/website/:id/skip

Request: `{ reason }`. The person couldn't send the form (it's broken, or the site is down). This marks the lead `failed`.

### GET /api/ext/queue?tab=ready|forms|mine&q=&platform=instagram|facebook|website

`platform` is optional (empty = all).

Response: `{ ok, items: LeadCard[], note?: string }`. `note` explains why the list is empty, for example when the daily cap is reached.

| Tab | Contents |
|---|---|
| `ready` | Instagram / Facebook leads with a demo that nobody has contacted yet, ready drafts first. Website leads are left to the outreach bot (and Forms). |
| `forms` | `handoff` website leads that nobody else holds, oldest demo first. They need a person to send the contact form. |
| `viewed` | Warm leads: contacted website and social leads that really opened their demo (`viewSkip` in `src/lib/builder/views.ts` drops scanners, VPNs, link previews and views within 3 min of our message), newest view first. Cards carry `viewer` (views, place, device, WhatsApp number, Instagram / Facebook, and `signals`: the best move first). |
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
  contactForm?: ContactForm, // handoff leads only: { pageUrl, selector, fields, hasCaptcha, captchaType? }
}
```
