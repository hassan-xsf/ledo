// One-press DM (Instagram, Facebook Messenger): open the chat, type the draft, wait for the person to press Send.
// The extension never presses Send. When the message shows up in the thread, the page tells the service worker,
// which records Mark sent and tells the panel.
import { call } from "./api";
import type { LeadCard } from "./types";

export type DmRef = { kind: "website" | "social"; id: number; name: string };
export type DmSent = { type: "ledo-dm-sent"; ref: DmRef; text: string; channel: DmChannel };
/** Service worker → panel after a send was recorded. */
export type LeadUpdate = { type: "ledo-lead"; lead: LeadCard };
export type DmChannel = "instagram" | "messenger";

/** The DM channel this lead can be one-pressed on, for the given (or its default) channel. */
export function dmChannel(l: LeadCard, channel = l.channel): DmChannel | null {
  if (l.kind !== "social" || !l.demoUrl || !["ready", "contacted"].includes(l.stage)) return null;
  const ch = channel ?? (l.platform === "facebook" ? "messenger" : "instagram");
  return (ch === "instagram" && l.platform === "instagram") || (ch === "messenger" && l.platform === "facebook") ? ch : null;
}

/** Gets the draft (claims the lead), hands it to `onText` (clipboard), opens the chat in `tabId` and types it. */
export async function startDm(tabId: number, l: LeadCard, channel: DmChannel, onText: (t: string) => unknown, text?: string) {
  if (!text?.trim()) text = (await call<{ text: string }>(`/api/ext/leads/${l.kind}/${l.id}/draft`, { body: { channel } })).text;
  await Promise.resolve(onText(text)).catch(() => {});
  const bare = (u = "") => u.replace(/[?#].*$/, "").replace(/\/+$/, "").toLowerCase();
  if (bare((await chrome.tabs.get(tabId)).url) !== bare(l.url)) {
    await chrome.tabs.update(tabId, { url: l.url });
    await tabLoaded(tabId);
  }
  const ref: DmRef = { kind: l.kind, id: l.id, name: l.name };
  const [res] = await chrome.scripting.executeScript({ target: { tabId }, func: typeIntoDm, args: [text, ref, channel] });
  const r = res?.result as { ok: boolean; error?: string } | undefined;
  if (!r?.ok) throw new Error(r?.error ?? "Couldn't reach the chat");
}

function tabLoaded(tabId: number) {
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
export async function typeIntoDm(text: string, ref: DmRef, channel: DmChannel): Promise<{ ok: boolean; error?: string }> {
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

  let box: HTMLElement | undefined;
  let clicked = false;
  for (let i = 0; i < 40 && !box; i++) {
    box = composer();
    if (!box && !clicked) {
      const b = messageButton();
      if (b) (b.click(), (clicked = true));
    }
    if (!box) await sleep(500);
  }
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
