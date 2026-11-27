// One-press DM (Instagram, Facebook Messenger): open the chat, type the draft, wait for the person to press Send.
// The extension never presses Send. When the message shows up in the thread, the page tells the service worker,
// which records Mark sent and tells the panel.
import { ApiError, call } from "./api";
import type { LeadCard } from "./types";

export type DmRef = { kind: "website" | "social"; id: number; name: string };
export type DmSent = { type: "ledo-dm-sent"; ref: DmRef; text: string; channel: DmChannel };
/** Service worker → panel after a send was recorded. */
export type LeadUpdate = { type: "ledo-lead"; lead: LeadCard };
export type DmChannel = "instagram" | "messenger";

/** The DM channel this lead can be one-pressed on, for the given (or its default) channel. Facebook leads get a comment instead (canComment). */
export function dmChannel(l: LeadCard, channel = l.channel): DmChannel | null {
  if (l.kind !== "social" || !l.demoUrl || !["ready", "contacted"].includes(l.stage)) return null;
  return (channel ?? "instagram") === "instagram" && l.platform === "instagram" ? "instagram" : null;
}

/** Facebook leads on the Messenger (Facebook) channel: one press comments on their latest post. */
export const canComment = (l: LeadCard, channel = l.channel) =>
  // A viewed-demo follow-up is a private message, never a second public comment.
  !l.viewedDemo && l.kind === "social" && l.platform === "facebook" && !!l.demoUrl && ["ready", "contacted"].includes(l.stage) && (channel ?? "messenger") === "messenger";

// Same page = same host (minus www./m.), path and profile.php id; other query params and hashes are noise.
const pageKey = (u = "") => {
  try {
    const x = new URL(u);
    return `${x.hostname.replace(/^(www|m|web)\./, "")}${x.pathname.replace(/\/+$/, "")}?${x.searchParams.get("id") ?? ""}`.toLowerCase();
  } catch {
    return u;
  }
};

async function draftAndOpen(tabId: number, l: LeadCard, channel: DmChannel, onText: (t: string) => unknown, text?: string) {
  if (!text?.trim()) text = (await call<{ text: string }>(`/api/ext/leads/${l.kind}/${l.id}/draft`, { body: { channel } })).text;
  await Promise.resolve(onText(text)).catch(() => {});
  if (pageKey((await chrome.tabs.get(tabId)).url) !== pageKey(l.url)) {
    await chrome.tabs.update(tabId, { url: l.url });
    await tabLoaded(tabId);
  }
  return text;
}

/**
 * Facebook: gets the draft, opens their page in `tabId`, comments it on their latest post and, once the comment shows,
 * records Mark sent. Returns the updated lead. Throws (nothing marked) when it couldn't post.
 */
export async function startComment(tabId: number, l: LeadCard, onText: (t: string) => unknown, text?: string) {
  text = await draftAndOpen(tabId, l, "messenger", onText, text);
  const [res] = await chrome.scripting.executeScript({ target: { tabId }, func: commentOnLatestPost, args: [text] });
  const r = res?.result as { ok: boolean; error?: string; text?: string } | undefined;
  if (!r?.ok) throw new Error(`${r?.error ?? "Couldn't reach their page."} Comment by hand (the text is copied) and Mark sent, or Skip.`);
  // shortcut: recorded as channel "messenger" (the only Facebook channel the server knows); add a "comment" channel server-side if reports need to tell them apart.
  return (await call<{ lead: LeadCard }>(`/api/ext/leads/${l.kind}/${l.id}/sent`, { body: { text: r.text ?? text, channel: "messenger" } })).lead;
}

/**
 * Gets the draft (claims the lead), hands it to `onText` (clipboard), opens the chat in `tabId` and types it.
 * Returns the skipped lead when their Instagram profile has no Message button (auto-skipped), else nothing.
 */
export async function startDm(tabId: number, l: LeadCard, channel: DmChannel, onText: (t: string) => unknown, text?: string) {
  text = await draftAndOpen(tabId, l, channel, onText, text);
  const ref: DmRef = { kind: l.kind, id: l.id, name: l.name };
  const [res] = await chrome.scripting.executeScript({ target: { tabId }, func: typeIntoDm, args: [text, ref, channel] });
  const r = res?.result as { ok: boolean; error?: string; noMessage?: boolean } | undefined;
  // Profile loaded but has no Message button: skip the lead (cant_message) and hand back the skipped card.
  // 409 = can't skip (already contacted, e.g. a viewedDemo follow-up): hand it back unskipped so the caller just moves on.
  if (r?.noMessage)
    return call<{ lead: LeadCard }>(`/api/ext/leads/${l.kind}/${l.id}/skip`, { body: { reason: r.error } }).then(
      (x) => x.lead,
      (e) => (e instanceof ApiError && e.status === 409 ? l : Promise.reject(e)),
    );
  if (!r?.ok) throw new Error(r?.error ?? "Couldn't reach the chat");
}

export function tabLoaded(tabId: number) {
  return new Promise<void>((resolve) => {
    const done = () => (chrome.tabs.onUpdated.removeListener(on), clearTimeout(t), resolve());
    const on = (id: number, info: chrome.tabs.OnUpdatedInfo) => id === tabId && info.status === "complete" && done();
    const t = setTimeout(done, 20_000); // typeIntoDm waits for the composer itself
    chrome.tabs.onUpdated.addListener(on);
  });
}

/**
 * Runs inside instagram.com / facebook.com (isolated world). Self-contained: no imports.
 * Profile or page → clicks "Message" → waits for the composer → pastes the text → watches for the send.
 */
export async function typeIntoDm(text: string, ref: DmRef, channel: DmChannel): Promise<{ ok: boolean; error?: string; noMessage?: boolean }> {
  const w = window as unknown as { __ledoDm?: AbortController };
  w.__ledoDm?.abort(); // a second press on the same tab replaces the first
  const ac = new AbortController();
  w.__ledoDm = ac;

  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const norm = (s: string) => s.replace(/\s+/g, " ").trim();
  const boxes = () => [...document.querySelectorAll<HTMLElement>('[contenteditable="true"][role="textbox"]')].filter((b) => b.offsetParent);
  // Facebook pages show comment boxes too: never fall back to "any textbox" there, or the text lands in a comment.
  const composer = () => boxes().find((b) => /message/i.test(b.getAttribute("aria-label") ?? "")) ?? (channel === "instagram" ? boxes()[0] : undefined);
  const messageButton = () =>
    [...document.querySelectorAll<HTMLElement>('[role="button"], button, a')].find(
      (b) => b.offsetParent && (b.innerText.trim() === "Message" || b.getAttribute("aria-label") === "Message"),
    );

  // Instagram: "clearly no Message button" only once their profile header (with the handle) has rendered,
  // not behind a login wall and not private. Anything else stays an error, never an auto-skip.
  const handle = decodeURIComponent(location.pathname.split("/")[1] ?? "").toLowerCase();
  const profileLoaded = () =>
    channel === "instagram" &&
    !!handle &&
    !/^\/accounts\//.test(location.pathname) &&
    ![...document.querySelectorAll<HTMLElement>('input[name="password"]')].some((e) => e.offsetParent) &&
    !/this account is private/i.test(document.body.innerText) &&
    [...document.querySelectorAll<HTMLElement>("header")].some((h) => h.offsetParent && h.innerText.toLowerCase().includes(handle));

  let box: HTMLElement | undefined;
  let clicked = false;
  let noButton = false;
  for (let i = 0; i < 40 && !box; i++) {
    box = composer();
    if (!box && !clicked) {
      const b = messageButton();
      if (b) (b.click(), (clicked = true));
      else if (i >= 10 && profileLoaded()) noButton = true; // waited 5 s for the header buttons
    }
    if (noButton) break;
    if (!box) await sleep(500);
  }
  if (noButton) return { ok: false, noMessage: true, error: "No Message button on profile" };
  if (!box) return { ok: false, error: clicked ? "The chat didn't open." : "No Message button on this page. Open the chat by hand; the text is copied." };

  box.focus();
  const dt = new DataTransfer();
  dt.setData("text/plain", text);
  box.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
  await sleep(300);
  if (!norm(box.innerText)) document.execCommand("insertText", false, text); // editor ignored the paste
  if (!norm(box.innerText)) return { ok: false, error: "Couldn't type into the chat. Paste it yourself; the text is copied." };

  // Sent = the composer is empty and the message's opening now shows in the thread.
  // (Deleting the text by hand empties the composer too, but then the thread doesn't have it.)
  let pending = "";
  const capture = () => {
    const c = composer();
    if (c && norm(c.innerText)) pending = c.innerText.trim();
    return !!c && !!norm(c.innerText);
  };
  // Last edits right before Enter would slip past the poll: read the text on each edit and key, before the editor clears it.
  for (const ev of ["input", "keydown"]) document.addEventListener(ev, capture, { capture: true, signal: ac.signal });
  const timer = setInterval(() => {
    if (ac.signal.aborted) return clearInterval(timer);
    if (capture() || !pending) return;
    const snippet = norm(pending).slice(0, 25);
    if (!norm(document.body.innerText).includes(snippet)) return;
    ac.abort();
    clearInterval(timer);
    chrome.runtime.sendMessage({ type: "ledo-dm-sent", ref, text: pending, channel }).catch(() => {});
  }, 700);
  setTimeout(() => ac.abort(), 30 * 60_000); // matches the claim window
  return { ok: true };
}

/**
 * Runs inside facebook.com (isolated world). Self-contained: no imports.
 * Finds their newest non-pinned post, opens its comment box, pastes the text, submits it and waits until the
 * comment shows on the page. ok only once it does; nothing is marked sent otherwise.
 */
export async function commentOnLatestPost(text: string): Promise<{ ok: boolean; error?: string; text?: string }> {
  const w = window as unknown as { __ledoComment?: boolean };
  if (w.__ledoComment) return { ok: false, error: "Already posting a comment in this tab." };
  w.__ledoComment = true;
  try {
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const norm = (s: string) => s.replace(/\s+/g, " ").trim();
    const visible = (e: Element) => e.getClientRects().length > 0;
    const loginWall = () =>
      /^\/(login|checkpoint)/.test(location.pathname) || [...document.querySelectorAll('input[name="pass"]')].some(visible);
    // Top-level articles are posts; articles nested inside one are its comments.
    const posts = () =>
      [...document.querySelectorAll<HTMLElement>('[role="article"]')].filter((a) => visible(a) && !a.parentElement?.closest('[role="article"]') && norm(a.innerText));
    const pinned = (a: HTMLElement) => !!a.querySelector('[aria-label*="pinned" i]') || /\bpinned\b/i.test(a.innerText.slice(0, 300));

    let post: HTMLElement | undefined;
    for (let i = 0; i < 24 && !post; i++) {
      if (loginWall()) return { ok: false, error: "Facebook wants you to log in." };
      post = posts().find((a) => !pinned(a));
      if (!post) {
        if (i % 4 === 3) window.scrollBy(0, window.innerHeight); // the feed loads as you scroll
        await sleep(500);
      }
    }
    if (!post) return { ok: false, error: posts().length ? "Only a pinned post on their page." : "No posts found on their page." };
    post.scrollIntoView({ block: "center" });

    const boxIn = (root: ParentNode | undefined) =>
      root && [...root.querySelectorAll<HTMLElement>('[contenteditable="true"][role="textbox"]')].find((b) => visible(b) && /comment/i.test(b.getAttribute("aria-label") ?? ""));
    // Clicking Comment sometimes opens the post in a dialog with the box there.
    const dialog = () => [...document.querySelectorAll<HTMLElement>('[role="dialog"]')].filter(visible).pop();
    const findBox = () => boxIn(post) ?? boxIn(dialog());
    const commentButton = () =>
      [...post!.querySelectorAll<HTMLElement>('[role="button"], button')].find(
        (b) => visible(b) && (/^(leave a comment|write a comment|comment)\b/i.test(b.getAttribute("aria-label") ?? "") || norm(b.innerText) === "Comment"),
      );

    let box: HTMLElement | undefined;
    let clicked = false;
    for (let i = 0; i < 20 && !(box = findBox()); i++) {
      if (!clicked) {
        const b = commentButton();
        if (b) (b.click(), (clicked = true));
        else if (i >= 6) break;
      }
      await sleep(500);
    }
    if (!box) return { ok: false, error: clicked ? "Their post's comment box didn't open." : "Comments look turned off on their latest post." };

    box.click();
    box.focus();
    const dt = new DataTransfer();
    dt.setData("text/plain", text);
    box.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
    await sleep(300);
    if (!norm(box.innerText)) document.execCommand("insertText", false, text); // editor ignored the paste
    if (!norm(box.innerText)) return { ok: false, error: "Couldn't type into the comment box." };

    // Posted = the box is empty (or gone) and the comment's opening now shows on the page.
    const snippet = norm(text).slice(0, 25);
    const posted = () => {
      const b = findBox();
      return (!b || !norm(b.innerText)) && norm(document.body.innerText).includes(snippet);
    };
    const key = (type: string) =>
      box!.dispatchEvent(new KeyboardEvent(type, { key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true, cancelable: true }));
    key("keydown");
    key("keyup");
    for (let i = 0; i < 30; i++) {
      await sleep(500);
      if (posted()) return { ok: true, text };
      if (i === 6 && box.isConnected && norm(box.innerText)) {
        // Enter didn't submit: press the send button next to the box.
        let el: HTMLElement | null = box;
        for (let up = 0; up < 6 && el; up++, el = el.parentElement) {
          const send = [...el.querySelectorAll<HTMLElement>('[role="button"][aria-label], button[aria-label]')].find(
            (b) => visible(b) && !b.contains(box!) && /^(comment|post|post comment|submit|send)$/i.test(b.getAttribute("aria-label")!.trim()),
          );
          if (send) {
            send.click();
            break;
          }
        }
      }
    }
    return { ok: false, error: "Couldn't confirm the comment posted. Check their post." };
  } finally {
    w.__ledoComment = false;
  }
}
