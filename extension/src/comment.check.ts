// Run from the repo root: npx tsx extension/src/comment.check.ts  (uses the root Playwright install)
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { commentOnLatestPost } from "./dm";

// Fake Facebook page: a pinned post, then the newest real post (with an existing comment). "Leave a comment" opens a
// comment box; Enter posts its text as a nested comment article and clears it.
const post = (id: string, label: string, body: string) => `
<div role="article" id="${id}"><div>${label}</div><p>${body}</p>
  <div role="article">Comment by Sam: nice</div>
  <div role="button" aria-label="Leave a comment" class="c">Comment</div>
</div>`;
const html = `${post("pinned", "Pinned post", "Old news")}${post("latest", "2h", "New menu out")}
<script>
  document.querySelectorAll(".c").forEach((btn) => btn.onclick = () => setTimeout(() => {
    const a = btn.closest('[role="article"]');
    const c = document.createElement("div");
    c.contentEditable = "true"; c.setAttribute("role", "textbox"); c.setAttribute("aria-label", "Write a comment…");
    c.addEventListener("keydown", (e) => {
      if (e.key !== "Enter" || e.shiftKey) return;
      e.preventDefault();
      setTimeout(() => {
        const r = document.createElement("div"); r.setAttribute("role", "article"); r.textContent = c.innerText; a.appendChild(r);
        c.textContent = "";
      }, 400);
    });
    a.appendChild(c);
  }, 300));
</script>`;

const text = "Hi Shop, we built you a demo site";
// tsx (esbuild keepNames) wraps functions in __name(); the Vite build does not.
const run = `(() => { const __name = (fn) => fn; return (${commentOnLatestPost.toString()})(${JSON.stringify(text)}); })()`;
type R = { ok: boolean; error?: string; text?: string };

const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  await page.setContent(html);
  assert.deepEqual(await page.evaluate(run), { ok: true, text });
  assert.match(await page.locator("#latest").innerText(), /we built you a demo/, "commented on the newest post");
  assert.doesNotMatch(await page.locator("#pinned").innerText(), /we built you a demo/, "skipped the pinned post");
  assert.equal((await page.locator('#latest [role="textbox"]').innerText()).trim(), "", "box cleared");

  // Box takes the text but never posts (offline, blocked): not ok, so nothing gets marked sent.
  await page.setContent(html.replace("a.appendChild(r);", ""));
  const stuck = (await page.evaluate(run)) as R;
  assert.equal(stuck.ok, false);
  assert.match(stuck.error!, /Couldn't confirm/);

  await page.setContent(`<div role="article"><p>Post with comments off</p></div>`);
  assert.match(((await page.evaluate(run)) as R).error!, /turned off/);

  await page.setContent(`<form><input name="email"><input name="pass" type="password"></form>`);
  assert.match(((await page.evaluate(run)) as R).error!, /log in/);

  await page.setContent(`<p>No posts yet</p>`);
  assert.match(((await page.evaluate(run)) as R).error!, /No posts/);
  console.log("comment checks passed");
} finally {
  await browser.close();
}
