// Run from the repo root: npx tsx extension/src/fill.check.ts  (uses the root Playwright install)
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { fillContactForm } from "./fill";

// A React-style form: scraped selector for name/email/message, an unlisted required phone, a consent box,
// a required select, an optional unknown field, a captcha response field and a submit button.
const html = `<form id="f" onsubmit="window.submitted=true;return false">
  <input id="n" name="your-name" placeholder="Name">
  <input id="e" name="your-email" type="email">
  <label for="p">Phone</label><input id="p" name="tel" required>
  <select id="s" name="service" required><option value="">Select…</option><option>Lawn care</option><option>Other</option></select>
  <input id="x" name="field_9">
  <label><input id="c" type="checkbox" name="agree"> I agree to the privacy policy</label>
  <textarea id="m" name="msg"></textarea>
  <textarea id="g" name="g-recaptcha-response" required></textarea>
  <button type="submit">Send</button>
</form>
<script>
  // Mimic React: track input events, not raw value writes.
  window.events = 0; document.addEventListener("input", () => window.events++, true);
</script>`;

const form = {
  pageUrl: "https://example.com/contact",
  selector: "#f",
  fields: [
    { selector: "#gone", name: "your-name", type: "text", required: true, role: "name" },
    { selector: "#e", type: "email", required: true, role: "email" },
    { selector: "#m", type: "textarea", required: true, role: "message" },
  ],
  hasCaptcha: true,
};
const values = {
  name: "Sam Lee", firstName: "Sam", lastName: "Lee", email: "sam@kyne.dev", phone: "+1 555 0100",
  company: "Kyne", website: "https://kyne.dev", subject: "Your site", message: "Hi there",
};

// tsx (esbuild keepNames) wraps functions in __name(); the Vite build does not.
const run = (f: unknown) => `(() => { const __name = (fn) => fn; return (${fillContactForm.toString()})(${JSON.stringify(f)}, ${JSON.stringify(values)}); })()`;

const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  await page.setContent(html);
  const r = await page.evaluate(run(form));
  const v = (id: string) => page.$eval(`#${id}`, (el) => (el as HTMLInputElement).value);
  assert.deepEqual(r, { filled: 6, found: true });
  assert.equal(await v("n"), "Sam Lee"); // found by name after the scraped selector missed
  assert.equal(await v("e"), "sam@kyne.dev");
  assert.equal(await v("m"), "Hi there");
  assert.equal(await v("p"), "+1 555 0100"); // unlisted, inferred from its label
  assert.equal(await v("s"), "Other"); // preferred over the first option
  assert.equal(await v("x"), ""); // optional and unidentified: left alone
  assert.equal(await v("g"), ""); // captcha response: never touched
  assert.equal(await page.$eval("#c", (el) => (el as HTMLInputElement).checked), true);
  assert.ok(((await page.evaluate("window.events")) as number) >= 4, "fires input events");
  assert.equal(await page.evaluate("window.submitted"), undefined, "never submits");

  await page.setContent("<p>no form here</p>");
  assert.deepEqual(await page.evaluate(run(form)), { filled: 0, found: false });
  console.log("fill checks passed");
} finally {
  await browser.close();
}
