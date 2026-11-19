// Run from the repo root: npx tsx extension/src/dm.check.ts  (uses the root Playwright install)
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { typeIntoDm } from "./dm";

// Fake profile: a "Message" button that opens a chat. Enter posts the composer's text to the thread
// and clears it (like Instagram / Messenger). chrome.runtime is stubbed to record the report.
const html = `<div role="button" id="msg">Message</div><div id="thread"></div>
<script>
  window.reports = [];
  window.chrome = { runtime: { sendMessage: (m) => (window.reports.push(m), Promise.resolve()) } };
  document.getElementById("msg").onclick = () => setTimeout(() => {
    const c = document.createElement("div");
    c.contentEditable = "true"; c.setAttribute("role", "textbox"); c.setAttribute("aria-label", "Message");
    c.addEventListener("keydown", (e) => {
      if (e.key !== "Enter" || e.shiftKey) return;
      e.preventDefault();
      const b = document.createElement("p"); b.textContent = c.innerText; document.getElementById("thread").appendChild(b);
      c.textContent = "";
    });
    document.body.appendChild(c);
  }, 300);
</script>`;

const ref = { kind: "social", id: 7, name: "Shop" };
const text = "Hi Shop, we built you a demo";
// tsx (esbuild keepNames) wraps functions in __name(); the Vite build does not.
const run = `(() => { const __name = (fn) => fn; return (${typeIntoDm.toString()})(${JSON.stringify(text)}, ${JSON.stringify(ref)}, "messenger"); })()`;
const reports = (page: import("playwright").Page) => page.evaluate("window.reports") as Promise<any[]>;

const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  await page.setContent(html);
  assert.deepEqual(await page.evaluate(run), { ok: true });
  const box = page.locator('[role="textbox"]');
  assert.equal((await box.innerText()).trim(), text); // typed, not sent
  await page.waitForTimeout(1500);
  assert.equal((await reports(page)).length, 0, "never sends on its own");

  // Cleared by hand: not a send.
  await box.press("Control+A");
  await box.press("Delete");
  await page.waitForTimeout(1500);
  assert.equal((await reports(page)).length, 0, "clearing the box is not a send");

  // Typed again and sent: reported once with what was actually sent.
  await box.pressSequentially(text + " today");
  await box.press("Enter");
  await page.waitForFunction("window.reports.length === 1", null, { timeout: 3000 });
  const [rep] = await reports(page);
  assert.equal(rep.type, "ledo-dm-sent");
  assert.deepEqual(rep.ref, ref);
  assert.equal(rep.channel, "messenger");
  assert.equal(rep.text, text + " today");
  await page.waitForTimeout(1500);
  assert.equal((await reports(page)).length, 1, "reported once");

  await page.setContent("<p>private profile</p><script>window.chrome={runtime:{sendMessage(){}}}</script>");
  const none = (await page.evaluate(run)) as { ok: boolean; error?: string };
  assert.equal(none.ok, false);
  assert.match(none.error!, /No Message button/);
  assert.ok(!(none as any).noMessage, "not an Instagram profile: never an auto-skip");

  // Instagram profile: header with the handle loaded, no Message button → noMessage (auto-skip).
  // Login wall, private account or a header that never shows the handle → plain error.
  const ig = (body: string) => page.route("https://www.instagram.com/**", (r) => r.fulfill({ contentType: "text/html", body: `${body}<script>window.chrome={runtime:{sendMessage(){}}}</script>` }));
  const igRun = run.replace('"messenger"', '"instagram"');
  for (const [body, skip] of [
    [`<nav><a href="/direct/inbox/">Messages</a></nav><header><h2>shop</h2><div role="button">Follow</div></header>`, true],
    [`<header><h2>shop</h2></header><p>This account is private</p>`, false],
    [`<header><h2>shop</h2></header><form><input name="password" type="password"></form>`, false],
    [`<header><h2>loading</h2></header>`, false],
  ] as const) {
    await page.unrouteAll();
    await ig(body);
    await page.goto("https://www.instagram.com/shop/");
    const r = (await page.evaluate(igRun)) as { ok: boolean; noMessage?: boolean };
    assert.equal(r.ok, false);
    assert.equal(!!r.noMessage, skip, body);
  }
  console.log("dm checks passed");
} finally {
  await browser.close();
}
