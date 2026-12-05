import "@/lib/load-env";
import assert from "node:assert/strict";
import { load } from "cheerio";
import { detectContactForms, pickBestForm } from "@/lib/scraper/forms";
import { closeBrowser, fallbackValue, fittingValue, submitContactForm, type FormValues } from "./form";

// Fill traps seen on real failed leads: JS-only required fields (Duda/Divi), "*" labels, service checkbox groups,
// Gravity radio groups, native date input, math anti-spam, a type=tel ZIP, a strict phone pattern, a visible honeypot.
// The page only says "Thank you" when every one is handled; otherwise it names the first it caught.
const html = `<!doctype html><body><form id="f" novalidate>
  <label for="n">Name</label><input id="n" name="n">
  <label for="e">Email</label><input id="e" name="e" type="email">
  <label for="p">Phone</label><input id="p" name="p" type="tel" pattern="[0-9]{10,12}">
  <label for="a">Street address *</label><input id="a">
  <input id="z" type="tel" placeholder="85201">
  <label for="s">Type of project</label><select id="s"><option value="">Select</option><option>Patio</option><option>Other</option></select>
  <div><label><input type="checkbox" class="svc">Mowing</label><label><input type="checkbox" class="svc">Not sure</label></div>
  <label><input type="radio" name="r" value="in">Opt-In</label><label><input type="radio" name="r" value="out">Opt-Out</label>
  <label for="d">Preferred start</label><input id="d" type="date">
  <label for="m">Anti-spam: what is 5 + 6?</label><input id="m">
  <label for="h">If you are human, leave this field blank</label><input id="h">
  <label><input type="checkbox" name="news">Subscribe to our newsletter</label>
  <label for="msg">Message</label><textarea id="msg" name="msg"></textarea>
  <button type="submit">Send</button>
</form><p id="out"></p><script>
document.getElementById("f").addEventListener("submit", (ev) => {
  ev.preventDefault();
  const v = (id) => document.getElementById(id).value;
  const err =
    !v("a") ? "address" : !/^\\d{5}$/.test(v("z")) ? "zip " + v("z") : !v("s") ? "select" :
    !document.querySelector(".svc:checked") ? "services" : !document.querySelector("[name=r]:checked") ? "radio" :
    !/^\\d{4}-\\d{2}-\\d{2}$/.test(v("d")) ? "date " + v("d") : v("m") !== "11" ? "math " + v("m") :
    v("h") ? "honeypot" : !document.getElementById("p").checkValidity() ? "phone " + v("p") :
    document.querySelector("[name=news]").checked ? "newsletter" : "";
  document.getElementById("out").textContent = err ? "Error: invalid " + err : "Thank you, message sent.";
});
</script></body>`;
const pageUrl = `data:text/html,${encodeURIComponent(html)}`;
const form = pickBestForm(detectContactForms(load(html), "https://example.com/contact"))!;

const values: FormValues = {
  name: "Hassan Kyne", firstName: "Hassan", lastName: "Kyne", email: "hello@kyne.dev", phone: "+92 348 0326113",
  company: "Kyne.dev", website: "https://kyne.dev", subject: "Hi", message: "Hello there",
};
const res = await submitContactForm({ ...form, pageUrl }, values, { dryRun: false, confirmTimeoutMs: 5_000 });
assert.equal(res.ok, true, `${res.reason}: ${res.confirmationText}`);

// The site refuses in words we don't know, over things left as-is the first time: a dropdown parked on a
// placeholder that has a value, and an unmarked "I agree" box. The bot fills every blank and sends once more.
const strict = `<!doctype html><body><form id="f" novalidate>
  <label for="n">Name</label><input id="n" name="n">
  <label for="e">Email</label><input id="e" name="e" type="email">
  <select id="t"><option value="pt">Property Type</option><option value="res">Residential</option></select>
  <label><input type="checkbox" id="ok">I agree</label>
  <label for="msg">Message</label><textarea id="msg" name="msg"></textarea>
  <button type="submit">Send</button>
</form><p id="out"></p><script>
let tries = 0;
document.getElementById("f").addEventListener("submit", (ev) => {
  ev.preventDefault(); tries++;
  const bad = document.getElementById("t").value === "pt" || !document.getElementById("ok").checked;
  document.getElementById("out").textContent = bad ? "Pick the one that fits (" + tries + ")" : "Thank you, message sent.";
});
</script></body>`;
const strictForm = pickBestForm(detectContactForms(load(strict), "https://example.com/contact"))!;
const res2 = await submitContactForm({ ...strictForm, pageUrl: `data:text/html,${encodeURIComponent(strict)}` }, values, { dryRun: false, confirmTimeoutMs: 5_000 });
assert.equal(res2.ok, true, `${res2.reason}: ${res2.confirmationText}`);
assert.match(res2.confirmationText ?? "", /after filling blanks/);

// A US phone mask (no pattern, so checkValidity passes) turns "+92 348…" into "1 (923) 480-3261", someone else's number.
const masked = `<!doctype html><body><form id="f" novalidate>
  <label for="n">Name</label><input id="n" name="n">
  <label for="e">Email</label><input id="e" name="e" type="email">
  <label for="p">Phone *</label><input id="p" name="p" type="tel" required>
  <label for="msg">Message</label><textarea id="msg" name="msg"></textarea>
  <button type="submit">Send</button>
</form><p id="out"></p><script>
const p = document.getElementById("p");
p.addEventListener("input", () => {
  const d = p.value.replace(/\\D/g, "").replace(/^1/, "").slice(0, 10);
  p.value = d ? "1 (" + d.slice(0, 3) + ") " + d.slice(3, 6) + "-" + d.slice(6) : "";
});
document.getElementById("f").addEventListener("submit", (ev) => {
  ev.preventDefault();
  document.getElementById("out").textContent = "Thank you, we will call " + p.value + " / " + document.getElementById("msg").value;
});
</script></body>`;
const maskedForm = pickBestForm(detectContactForms(load(masked), "https://example.com/contact"))!;
const res3 = await submitContactForm({ ...maskedForm, pageUrl: `data:text/html,${encodeURIComponent(masked)}` }, values, { dryRun: false, confirmTimeoutMs: 5_000 });
assert.equal(res3.ok, true, `${res3.reason}: ${res3.confirmationText}`);
assert.match(res3.confirmationText ?? "", /555-0143/);
assert.match(res3.confirmationText ?? "", /placeholder, so please reply by email/);

assert.equal(fallbackValue({ tag: "input", type: "text" }, "Spam control: what is 7 + 2?", values), "9");
assert.equal(fallbackValue({ tag: "input", type: "text" }, "Lot size 1-2 acres", values), "N/A");
assert.match(fallbackValue({ tag: "input", type: "text" }, "Preferred Start Date *", values), /^\d{2}\/\d{2}\/\d{4}$/);

// Real failures 12-05: a field's own pattern/minlength refused our stand-in.
assert.equal(fittingValue({ pattern: "[0-9]{3}-[0-9]{3}-[0-9]{4}", min: -1, max: -1 }, {}), "202-555-0143");
assert.equal(fittingValue({ pattern: "[0-9]{5}", min: -1, max: -1 }, { zip: "33602" }), "33602");
assert.match(fittingValue({ pattern: "[0-9]{4}-[0-9]{2}-[0-9]{2}", min: -1, max: -1 }, {})!, /^\d{4}-\d{2}-\d{2}$/);
assert.equal(fittingValue({ pattern: null, min: 6, max: -1 }, { zip: "78750" }), "Not applicable");
assert.equal(fittingValue({ pattern: "[a-z", min: -1, max: -1 }, {}), null);

await closeBrowser();
console.log("form fill checks passed");
