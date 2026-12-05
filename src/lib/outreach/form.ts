import { mkdir } from "node:fs/promises";
import path from "node:path";
import { load } from "cheerio";
import { chromium, type Browser, type Locator, type Page, type Response } from "playwright";
import { env } from "@/lib/env";
import { detectContactForms, pickBestForm } from "@/lib/scraper/forms";
import type { ContactForm, ContactFormField, ContactFormFieldRole } from "@/lib/types";

/** What we type into the lead's contact form. */
export interface FormValues {
  name: string;
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  company: string;
  website: string;
  subject: string;
  message: string;
  /** The lead's own ZIP, for required ZIP fields (often checked against the service area). */
  zip?: string;
}

export interface SubmitOptions {
  /** Used in the screenshot file name. */
  leadId?: number;
  /** Fill but don't submit. Defaults to OUTREACH_DRY_RUN. */
  dryRun?: boolean;
  /** Page load timeout. */
  timeoutMs?: number;
  /** How long to wait for a success/failure signal after submitting. */
  confirmTimeoutMs?: number;
}

export interface SubmitResult {
  ok: boolean;
  /** Failure reason, or "dry_run". e.g. captcha, form_not_found, validation, no_confirmation, no_backend, http_500 */
  reason?: string;
  /** Relative to the project root, e.g. "screenshots/lead-12-1730000000000.png". */
  screenshotPath?: string;
  /** The success text / signal we saw. */
  confirmationText?: string;
  /** The saved form wasn't on the page; this one was found on the rendered page instead. Save it on the lead. */
  repairedForm?: ContactForm;
}

const SCREENSHOT_DIR = "screenshots";
const SUCCESS_TEXT = /(thank(s| you)|received|we('|’)?ll be in touch|we will (be in touch|get back|contact)|get back to you|message (has been |was )?sent|successfully|success|submitted)/gi;
const ERROR_TEXT = /(this field is required|is required|required field|please,? (enter|fill|provide|complete|select|choose|correct)|enter (a|an|the|your) |(pick|select|choose) (the|one|at least|a|an) |can('|’)?t be (blank|empty)|cannot be (blank|empty)|must not be empty|invalid|is not valid|there (was|is) (a problem|an error)|error (occurred|sending)|failed to send|could not be sent|not connected yet)/gi;
const SUCCESS_URL = /(thank|success|confirm|submitted|sent|received)/i;
const CAPTCHA_WIDGET =
  '.g-recaptcha:not([data-size="invisible"]), .h-captcha, .cf-turnstile, iframe[src*="recaptcha"][src*="/anchor"]:not([src*="size=invisible"]), iframe[src*="hcaptcha.com"], iframe[src*="challenges.cloudflare.com"]';
// Wix shows a "Verification: please confirm you're human" modal only after submit.
const HUMAN_CHECK = /confirm (that )?you('|’)?re (a )?human|verify (that )?you('|’)?re (a )?human|i('|’)?m not a robot/i;
const CAPTCHA_CHALLENGE = 'iframe[src*="recaptcha/api2/bframe"], iframe[src*="hcaptcha.com"][src*="challenge"], iframe[title*="challenge" i]';

// ── Browser lifecycle ───────────────────────────────────────────────────────

let browserPromise: Promise<Browser> | null = null;

function getBrowser(): Promise<Browser> {
  browserPromise ??= chromium.launch({ headless: env.PLAYWRIGHT_HEADLESS }).catch((err) => {
    browserPromise = null;
    throw err;
  });
  return browserPromise;
}

/** Close the shared browser. Safe to call when none is open. */
export async function closeBrowser() {
  const pending = browserPromise;
  browserPromise = null;
  if (pending) await pending.then((b) => b.close()).catch(() => {});
}

/** Desktop Chrome UA matching the bundled Chromium, without "HeadlessChrome". */
function userAgentFor(browser: Browser): string {
  const major = browser.version().split(".")[0] || "140";
  return `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`;
}

// ── Public API ──────────────────────────────────────────────────────────────

/**
 * Open the lead's contact page, fill the form from `values` and submit it.
 * Never solves captchas: a form flagged with one is refused before loading.
 * In dry-run mode the form is filled and screenshotted but not submitted.
 */
export async function submitContactForm(
  form: ContactForm,
  values: FormValues,
  opts: SubmitOptions = {},
): Promise<SubmitResult> {
  if (form.hasCaptcha) return { ok: false, reason: "captcha" };
  const first = await attempt(form, values, opts);
  if (first.ok || first.reason !== "validation" || !PHONE_REJECTED.test(first.confirmationText ?? "")) return first;
  // US forms reject a non-US number: send a placeholder and put the real number in the message.
  const retry = await attempt(form, { ...values, phone: PLACEHOLDER_PHONE }, opts);
  return retry.ok ? { ...retry, confirmationText: `${retry.confirmationText ?? ""} (placeholder phone)`.trim() } : retry;
}

const PHONE_REJECTED = /phone|digit|area code|mobile|\btel\b/i;
// ponytail: 555-01xx is reserved as fictional but passes NANP/libphonenumber checks (222 isn't a real area code).
const PLACEHOLDER_PHONE = "2025550143";
const PLACEHOLDER_NOTE = "The phone number above is a placeholder, so please reply by email.";

/** The fake number went into the form (retry or a US mask): say so in the message so nobody calls it. */
async function notePlaceholderPhone(formEl: Locator) {
  const used = await formEl.locator("input").evaluateAll(
    (els, ph) => els.some((e) => (e as HTMLInputElement).value.replace(/\D/g, "").includes(ph)), PLACEHOLDER_PHONE,
  ).catch(() => false);
  if (!used) return;
  const box = formEl.locator("textarea").first();
  const text = await box.inputValue({ timeout: 2_000 }).catch(() => null);
  if (text == null || text.includes(PLACEHOLDER_NOTE)) return;
  await box.fill(`${text}\n\n${PLACEHOLDER_NOTE}`, { timeout: 5_000 }).catch(() => {});
}

async function attempt(form: ContactForm, values: FormValues, opts: SubmitOptions): Promise<SubmitResult> {
  const dryRun = opts.dryRun ?? env.OUTREACH_DRY_RUN;

  const browser = await getBrowser();
  const context = await browser.newContext({
    userAgent: userAgentFor(browser),
    viewport: { width: 1366, height: 820 },
    locale: "en-US",
    extraHTTPHeaders: { "Accept-Language": "en-US,en;q=0.9" },
  });
  const page = await context.newPage();
  const dialogs: string[] = [];
  page.on("dialog", (d) => {
    dialogs.push(d.message());
    d.accept().catch(() => {});
  });

  let result: SubmitResult;
  try {
    result = await fillAndSubmit(page, form, values, dryRun, dialogs, opts);
  } catch (err) {
    result = { ok: false, reason: `error: ${err instanceof Error ? err.message.split("\n")[0] : String(err)}` };
  }
  try {
    result.screenshotPath = await screenshot(page, opts.leadId);
  } catch {
    // Page may have crashed or closed; the result still stands.
  }
  await context.close().catch(() => {});
  return result;
}

async function fillAndSubmit(
  page: Page,
  form: ContactForm,
  values: FormValues,
  dryRun: boolean,
  dialogs: string[],
  opts: SubmitOptions,
): Promise<SubmitResult> {
  await page.goto(form.pageUrl, { waitUntil: "domcontentloaded", timeout: opts.timeoutMs ?? 30_000 });
  await page.waitForLoadState("networkidle", { timeout: 8_000 }).catch(() => {});

  if (await page.locator('meta[name="generator" i][content*="wix.com" i]').count().catch(() => 0)) {
    return { ok: false, reason: "captcha", confirmationText: "Wix form (asks for human verification after submit)" };
  }

  let formEl = await locateForm(page, form);
  let repairedForm: ContactForm | undefined;
  if (!formEl) {
    // The site changed, or the form only exists after JS ran: detect it again on the rendered page.
    const fresh = pickBestForm(detectContactForms(load(await page.content()), page.url()));
    formEl = fresh && (await locateForm(page, fresh));
    if (!fresh || !formEl) return { ok: false, reason: "form_not_found" };
    form = repairedForm = fresh;
    if (fresh.hasCaptcha) return { ok: false, reason: "captcha", repairedForm };
  }
  await formEl.scrollIntoViewIfNeeded().catch(() => {});
  const result = await fillAndSubmitForm(page, formEl, form, values, dryRun, dialogs, opts);
  return repairedForm ? { ...result, repairedForm } : result;
}

async function fillAndSubmitForm(
  page: Page,
  formEl: Locator,
  form: ContactForm,
  values: FormValues,
  dryRun: boolean,
  dialogs: string[],
  opts: SubmitOptions,
): Promise<SubmitResult> {
  if (await hasVisibleCaptcha(formEl)) return { ok: false, reason: "captcha" };
  // Explicit-render Turnstile / hCaptcha leave only a hidden response field until they run; headless never passes them.
  if (await formEl.locator('[name="cf-turnstile-response"], [name="h-captcha-response"]').count().catch(() => 0)) {
    return { ok: false, reason: "captcha", confirmationText: "Turnstile/hCaptcha response field in form" };
  }
  // Webflow's built-in Turnstile is invisible but silently drops headless submits.
  if (await formEl.evaluate((f) => f.hasAttribute("data-turnstile-sitekey")).catch(() => false)) {
    return { ok: false, reason: "captcha", confirmationText: "Webflow Turnstile" };
  }

  const filled = (await fillKnownFields(page, formEl, form.fields, values)) + (await fillTheRest(formEl, values));
  if (filled === 0) return { ok: false, reason: "no_fields_filled" };
  await notePlaceholderPhone(formEl);
  // Duda loads its reCAPTCHA on first focus, so it only shows up now that the fields have been touched.
  if (await hasVisibleCaptcha(formEl)) return { ok: false, reason: "captcha" };

  if (dryRun) return { ok: true, reason: "dry_run", confirmationText: `Filled ${filled} field(s); not submitted (dry run)` };

  const confirmMs = opts.confirmTimeoutMs ?? 15_000;
  const first = await submitAndConfirm(page, formEl, form, values, dialogs, confirmMs);
  // The site wanted something we left blank, often in words we don't recognise ("Pick the one that fits"):
  // put N/A / any option in everything still empty and send once more. Only the message matters.
  // no_confirmation means no 2xx POST carried our data, so this doesn't send a duplicate.
  if (first.ok || !/^(validation|no_confirmation|no_request_sent)$/.test(first.reason ?? "")) return first;
  if (!(await formEl.isVisible().catch(() => false))) return first;
  if ((await fillTheRest(formEl, values, true)) === 0) return first;
  await notePlaceholderPhone(formEl);
  const second = await submitAndConfirm(page, formEl, form, values, dialogs, confirmMs);
  if (second.ok) return { ...second, confirmationText: `${second.confirmationText ?? ""} (after filling blanks)`.trim() };
  // The site's error message is already on screen from the first try, so the second sees "no change": keep the real reason.
  return first.reason === "validation" && second.reason === "no_request_sent" ? { ...first, screenshotPath: second.screenshotPath } : second;
}

// ── Locating ────────────────────────────────────────────────────────────────

async function firstVisible(locator: Locator): Promise<Locator | null> {
  const count = await locator.count().catch(() => 0);
  for (let i = 0; i < Math.min(count, 10); i++) {
    const item = locator.nth(i);
    if (await item.isVisible().catch(() => false)) return item;
  }
  return null;
}

/** The form by its scraped selector, else the visible form containing a textarea. */
async function locateForm(page: Page, form: ContactForm): Promise<Locator | null> {
  const candidates = [form.selector, "form:has(textarea)", "form:has(input[type=email])"].filter(Boolean);
  const find = async () => {
    for (const selector of candidates) {
      const found = await firstVisible(page.locator(selector)).catch(() => null);
      if (found) return found;
    }
    return null;
  };
  const found = await find();
  if (found) return found;
  // Lazy forms render after a late script, or (Duda) stay visibility:hidden until scrolled into view: scroll in steps.
  await page
    .evaluate("(async () => { for (let y = 0; y < document.body.scrollHeight && y < 40000; y += 600) { window.scrollTo(0, y); await new Promise((r) => setTimeout(r, 200)); } })()")
    .catch(() => {});
  for (let i = 0; i < 4; i++) {
    await page.waitForTimeout(1_000);
    const late = await find();
    if (late) return late;
  }
  // Popup forms (Elementor etc.) only appear once a "Get a quote" button opens them.
  const ctas = page.locator('button, [role=button], a[href^="#"], a[href=""], a:not([href])').filter({ hasText: POPUP_CTA });
  for (let i = 0; i < Math.min(await ctas.count().catch(() => 0), 6); i++) {
    const cta = ctas.nth(i);
    if (!(await cta.isVisible().catch(() => false))) continue;
    await cta.click({ timeout: 3_000 }).catch(() => cta.dispatchEvent("click").catch(() => {}));
    await page.waitForTimeout(1_500);
    const opened = await find();
    if (opened) return opened;
  }
  return null;
}

const POPUP_CTA = /quote|estimate|contact|get started|consultation|request|book/i;

async function hasVisibleCaptcha(scope: Locator): Promise<boolean> {
  return (await firstVisible(scope.locator(CAPTCHA_WIDGET))) !== null;
}

// ── Filling ─────────────────────────────────────────────────────────────────

const pause = (min = 120, max = 420) => new Promise((r) => setTimeout(r, min + Math.random() * (max - min)));

interface FieldMeta {
  tag: string;
  type: string;
  name: string;
  label: string;
  required: boolean;
  value: string;
  /** Honeypot: "leave this blank", tabindex -1, or parked off-screen. Filling it marks us as a bot. */
  trap: boolean;
}

const HONEYPOT = /leave (this|it)?\s*(field )?(blank|empty)|if you are (a )?human|don('|’)?t fill|not a human|bot.?field|honeypot|ak_hp|apbct/i;

/** Fill each scraped field by role. Returns how many were filled. */
async function fillKnownFields(page: Page, formEl: Locator, fields: ContactFormField[], values: FormValues): Promise<number> {
  let filled = 0;
  for (const field of fields) {
    // Scraped selectors are anchored to the scraped form's selector, which can point at a hidden duplicate
    // (CF7 renders the same form twice with different action ids), so also look the field up by name in formEl.
    const byName = field.name ? formEl.locator(`[name="${field.name.replace(/["\\]/g, "\\$&")}"]`) : null;
    const el = (await firstVisible(formEl.locator(field.selector)).catch(() => null)) ??
      (byName && (await firstVisible(byName).catch(() => null))) ??
      (await firstVisible(page.locator(field.selector)).catch(() => null));
    if (!el) {
      // Styled consent boxes often hide the real input; anything else hidden is a honeypot.
      if (field.role === "consent" && (await checkHidden((byName ?? formEl.locator(field.selector)).first()))) filled++;
      continue;
    }
    const meta = await readMeta(el).catch(() => null);
    if (!meta) continue;
    const required = field.required || meta.required;
    // Optional fields the scraper couldn't identify are left alone.
    if (field.role === "unknown" && !required) continue;
    const role = field.role === "unknown"
      ? inferRole(`${field.label ?? ""} ${field.name ?? ""} ${meta.label} ${meta.name}`, meta)
      : field.role;
    // Our only number is Pakistani: leave optional phone boxes blank.
    if (role === "phone" && !required) continue;
    // One odd control (a div behind a label, a detached node) shouldn't sink the whole form.
    if (await fillElement(el, meta, role, values, required).catch(() => false)) filled++;
    await pause();
  }
  return filled;
}

async function checkHidden(el: Locator): Promise<boolean> {
  const isCheckbox = await el.evaluate((n) => (n as HTMLInputElement).type === "checkbox").catch(() => false);
  if (!isCheckbox) return false;
  return el.check({ force: true, timeout: 3_000 }).then(() => true, () => false);
}

/**
 * Fill what the scraped fields left. Many sites check "required" in their own JS without marking it (Duda, Divi,
 * Gravity radio groups, a "*" in the label), so: one pick in every choice group with nothing chosen, then a value in
 * every visible empty control. Optional/promo fields and honeypots are left alone. Returns how many were filled.
 * `everything` (after the site refused a submit): also tick lone boxes and move dropdowns off their first option.
 */
async function fillTheRest(formEl: Locator, values: FormValues, everything = false): Promise<number> {
  let filled = 0;
  for (const i of await choicesToPick(formEl)) {
    await checkChoice(formEl.locator("input").nth(i)).catch(() => {});
    filled++;
  }
  // A pick can reveal more fields ("Other, please specify"); they're visible by now.
  const controls = formEl.locator("input, textarea, select, [aria-required=true]");
  const count = Math.min(await controls.count(), 60);
  for (let i = 0; i < count; i++) {
    const el = controls.nth(i);
    if (!(await el.isVisible().catch(() => false))) continue;
    const meta = await readMeta(el).catch(() => null);
    if (!meta) continue;
    if (!["input", "textarea", "select"].includes(meta.tag)) {
      // aria-required group (fieldset of radio pills): pick the first option if none is chosen.
      const options = el.locator("input[type=radio], input[type=checkbox]");
      if ((await options.count()) && !(await el.locator("input:checked").count())) {
        await checkChoice(options.first());
        filled++;
      }
      continue;
    }
    if (meta.type === "checkbox") {
      // A lone required box ("I accept the terms"); groups were handled above.
      if ((meta.required || everything) && !(await el.isChecked().catch(() => true)) && (await fillElement(el, meta, "consent", values, true).catch(() => false))) filled++;
      continue;
    }
    // "Property Type" as the first option has a value, so it looks chosen.
    if (everything && meta.tag === "select") {
      if (await selectSensibleOption(el, true).catch(() => false)) filled++;
      continue;
    }
    if (meta.type === "radio" || meta.value.trim() !== "") continue;
    if (!meta.required && /optional|promo|coupon|discount|referr?al code/i.test(meta.label)) continue;
    const role = inferRole(`${meta.label} ${meta.name}`, meta);
    if (role === "phone" && !meta.required && !everything) continue;
    if (await fillElement(el, meta, role, values, true).catch(() => false)) filled++;
    await pause(80, 200);
  }
  return filled;
}

/**
 * Indexes (in formEl's `input` list) of one option to pick per radio/checkbox group with nothing chosen.
 * Groups: same name, else the nearest container holding several boxes. Consent/marketing boxes aren't groups.
 * Prefers "Other / Not sure / General" options. No named inner functions: tsx would inject __name into the page.
 */
async function choicesToPick(formEl: Locator): Promise<number[]> {
  return formEl
    .evaluate((f) => {
      const inputs = Array.from(f.querySelectorAll("input"));
      const groups = new Map<string, number[]>();
      const consent = /agree|consent|privacy|terms|subscribe|newsletter|sms|text message|marketing|updates|promotion/i;
      inputs.forEach((e, i) => {
        if (e.type !== "radio" && e.type !== "checkbox") return;
        const label = `${e.labels?.[0]?.textContent ?? ""} ${e.closest("label")?.textContent ?? ""} ${e.name}`;
        const seen = e.getClientRects().length > 0 || (e.labels?.[0]?.getClientRects().length ?? 0) > 0;
        if (!seen || e.disabled || (e.type === "checkbox" && consent.test(label))) return;
        const name = e.name.replace(/\[[^\]]*\]$/, "");
        let key = e.type === "radio" || inputs.filter((o) => o.type === e.type && o.name.replace(/\[[^\]]*\]$/, "") === name).length > 1 ? `${e.type}:${name}` : "";
        if (!key || !name) {
          let box = e.parentElement;
          while (box && box !== f && box.querySelectorAll(`input[type=${e.type}]`).length < 2) box = box.parentElement;
          key = `${e.type}@${box ? Array.from(f.querySelectorAll("*")).indexOf(box) : -1}`;
        }
        groups.set(key, [...(groups.get(key) ?? []), i]);
      });
      const picks: number[] = [];
      for (const [key, idx] of groups) {
        if (key.startsWith("checkbox") && idx.length < 2) continue;
        if (idx.some((i) => inputs[i].checked)) continue;
        const text = idx.map((i) => `${inputs[i].labels?.[0]?.textContent ?? ""} ${inputs[i].closest("label")?.textContent ?? ""} ${inputs[i].value}`);
        const best = text.findIndex((t) => /not sure|other|general|opt.?out|^\s*no\s*$/i.test(t));
        picks.push(idx[best >= 0 ? best : 0]);
      }
      return picks;
    })
    .catch(() => []);
}

async function readMeta(el: Locator): Promise<FieldMeta> {
  return el.evaluate((node) => {
    const input = node as HTMLInputElement;
    const id = input.id;
    const labelEl =
      (id ? document.querySelector(`label[for="${CSS.escape(id)}"]`) : null) ?? input.closest("label");
    const label = [labelEl?.textContent, input.getAttribute("aria-label"), input.getAttribute("placeholder")]
      .filter(Boolean)
      .join(" ");
    return {
      tag: node.tagName.toLowerCase(),
      type: (input.getAttribute("type") ?? (node.tagName === "TEXTAREA" ? "textarea" : "text")).toLowerCase(),
      name: `${input.getAttribute("name") ?? ""} ${id}`,
      label: label.replace(/\s+/g, " ").trim(),
      required: input.required || input.getAttribute("aria-required") === "true",
      value: "value" in input ? String(input.value ?? "") : "",
      offscreen: input.tabIndex < 0 || input.getBoundingClientRect().right < 0 || input.getBoundingClientRect().bottom < -window.scrollY,
    };
  }).then(({ offscreen, ...m }) => ({ ...m, trap: offscreen || HONEYPOT.test(`${m.label} ${m.name}`) }));
}

/** Guess a role from label/name text and input type. */
export function inferRole(text: string, meta: Pick<FieldMeta, "tag" | "type">): ContactFormFieldRole {
  const t = text.toLowerCase();
  // Before "tel": ZIP boxes are often type=tel, sometimes with only a "85201" placeholder.
  if (looksLikeZip(t)) return "unknown";
  if (meta.type === "email" || /e-?mail/.test(t)) return "email";
  if (meta.type === "tel" || /phone|mobile|cell|tel\b|telephone/.test(t)) return "phone";
  if (meta.type === "checkbox" && /consent|agree|privacy|terms|gdpr|accept|permission/.test(t)) return "consent";
  if (meta.tag === "textarea" || /message|comment|enquiry|inquiry|question|details|description|how can we help/.test(t)) return "message";
  if (/first.?name|fname|given/.test(t)) return "first_name";
  if (/last.?name|lname|surname|family/.test(t)) return "last_name";
  if (/company|business|organi[sz]ation/.test(t)) return "company";
  // "Job Site Address", "City name": not a website or a name, and not ours to fill with real data.
  if (/address|street|\bcity\b/.test(t)) return "unknown";
  if (meta.type === "url" || /web\s?site|\burl\b/.test(t)) return "website";
  if (/subject|topic|regarding/.test(t)) return "subject";
  if (/name/.test(t)) return "name";
  return "unknown";
}

function valueForRole(role: ContactFormFieldRole, values: FormValues): string | null {
  switch (role) {
    case "name": return values.name;
    case "first_name": return values.firstName;
    case "last_name": return values.lastName;
    case "email": return values.email;
    case "phone": return values.phone;
    case "company": return values.company;
    case "website": return values.website;
    case "subject": return values.subject;
    case "message": return values.message;
    default: return null;
  }
}

function looksLikeZip(text: string): boolean {
  // Label text comes first, so a "85201" placeholder leads even with the name/id appended.
  return /\b(zip|postal|postcode)/.test(text) || /^\s*\d{5}(-\d{4})?(\s|$)/.test(text);
}

// ponytail: a real-format ZIP for leads whose address has none; a site checking its service area still refuses it.
const PLACEHOLDER_ZIP = "10001";

/** A plausible answer for a required field we can't identify. Exported for form.check.ts. */
export function fallbackValue(meta: Pick<FieldMeta, "tag" | "type">, text: string, values: FormValues): string {
  const t = text.toLowerCase();
  // "Anti-spam: what is 5 + 6?"
  const sum = t.match(/(\d+)\s*(\+|plus|-|minus|x|×|\*|times)\s*(\d+)/);
  if (sum && /what is|solve|sum|=|\?|spam|human|captcha/.test(t)) {
    const [a, b] = [Number(sum[1]), Number(sum[3])];
    return String(/\+|plus/.test(sum[2]) ? a + b : /-|minus/.test(sum[2]) ? a - b : a * b);
  }
  // A week out: "preferred start date" pickers often refuse today or the past.
  const day = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);
  if (meta.type === "date") return day;
  if (meta.type === "datetime-local") return `${day}T10:00`;
  if (meta.type === "time") return "10:00";
  if (meta.type === "number") return "1";
  if (meta.tag === "textarea") return values.message;
  if (looksLikeZip(t)) return values.zip ?? PLACEHOLDER_ZIP;
  if (/\bdate\b/.test(t)) return `${day.slice(5, 7)}/${day.slice(8)}/${day.slice(0, 4)}`;
  // Not "N/A": address boxes often want 5+ characters.
  if (/address|street|city/.test(t)) return "Not applicable";
  if (/hear|\brefer|source|find us/.test(t)) return "Online search";
  if (/service|interest|project|help/.test(t)) return "Website";
  if (/budget/.test(t)) return "N/A";
  return "N/A";
}

/** Fill one control. Returns false if left untouched. */
async function fillElement(
  el: Locator,
  meta: FieldMeta,
  role: ContactFormFieldRole,
  values: FormValues,
  required: boolean,
): Promise<boolean> {
  if (meta.type === "hidden" || meta.type === "submit" || meta.type === "button" || meta.type === "file") return false;

  if (meta.type === "checkbox") {
    if (role !== "consent" && !required) return false;
    await checkChoice(el);
    return true;
  }
  if (meta.type === "radio") {
    if (!required) return false;
    await checkChoice(el);
    return true;
  }
  if (meta.tag === "select") return selectSensibleOption(el);
  if (meta.tag !== "input" && meta.tag !== "textarea") return false;
  if (meta.trap) return false;
  // The scraper calls a type=tel ZIP box "phone".
  if (role === "phone" && looksLikeZip(meta.label.toLowerCase())) role = "unknown";

  const value = valueForRole(role, values) ?? (required ? fallbackValue(meta, `${meta.label} ${meta.name}`, values) : null);
  if (!value) return false;

  await el.click({ timeout: 3_000 }).catch(() => {});
  // Native date/time inputs take ISO values; typing digits into them scrambles the segments.
  try {
    if (value.length > 80 || meta.tag === "textarea" || /^(date|datetime-local|time|month)$/.test(meta.type)) {
      await el.fill(value, { timeout: 5_000 });
    } else {
      await el.fill("", { timeout: 5_000 });
      await el.pressSequentially(value, { delay: 15 + Math.random() * 25 });
    }
  } catch {
    // Read-only date pickers (flatpickr goes read-only on focus): set below.
  }
  // Some sites reformat (phone masks) or refuse typing (date pickers); make sure something landed.
  if (!(await el.inputValue().catch(() => value))) {
    await el.fill(value, { timeout: 3_000 }).catch(() =>
      el.evaluate((n, v) => {
        const i = n as HTMLInputElement & { _flatpickr?: { setDate(d: string, fire: boolean): void } };
        if (i._flatpickr) return i._flatpickr.setDate(v, true);
        i.value = v;
        i.dispatchEvent(new Event("input", { bubbles: true }));
        i.dispatchEvent(new Event("change", { bubbles: true }));
      }, value),
    );
  }
  // A phone pattern that refuses "+92 …" (Divi, Shopify): digits only, then the US placeholder.
  // US masks pass checkValidity but cut "+92 3xx…" to "1 (923) xxx-xxxx", a stranger's number: check our digits survived.
  if (role === "phone") {
    let want = value;
    for (const next of [value.replace(/\D/g, ""), PLACEHOLDER_PHONE, null]) {
      const valid = await el.evaluate((n) => (n as HTMLInputElement).checkValidity()).catch(() => true);
      const got = (await el.inputValue().catch(() => want)).replace(/\D/g, "");
      if (valid && got.includes(want.replace(/\D/g, ""))) break;
      if (!next) break;
      want = next;
      await el.fill(next).catch(() => {});
    }
  }
  await fitConstraints(el, values);
  return true;
}

/**
 * The value broke the field's own pattern/minlength ("Online search" in a [0-9\-]* box, "N/A" in a 5-char address,
 * a mm/dd date in a yyyy-mm-dd box): swap in the first stand-in that fits. Fields that already pass are left alone.
 */
async function fitConstraints(el: Locator, values: FormValues) {
  const c = await el.evaluate((n) => {
    const i = n as HTMLInputElement;
    return i.validity && (i.validity.patternMismatch || i.validity.tooShort) ? { pattern: i.getAttribute("pattern"), min: i.minLength, max: i.maxLength } : null;
  }).catch(() => null);
  if (!c) return;
  const pick = fittingValue(c, values);
  if (pick) await el.fill(pick, { timeout: 3_000 }).catch(() => {});
}

/** Exported for form.check.ts. */
export function fittingValue(c: { pattern: string | null; min: number; max: number }, values: Pick<FormValues, "zip">): string | null {
  const day = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);
  let re: RegExp | null = null;
  try {
    re = c.pattern ? new RegExp(`^(?:${c.pattern})$`, "v") : null;
  } catch {
    try { re = new RegExp(`^(?:${c.pattern})$`, "u"); } catch { return null; }
  }
  // No pattern means only minlength failed: plain words, not a number in an address box.
  const candidates = !re ? ["Not applicable"] : [values.zip ?? PLACEHOLDER_ZIP, "202-555-0143", PLACEHOLDER_PHONE, "(202) 555-0143", day, `${day.slice(5, 7)}/${day.slice(8)}/${day.slice(0, 4)}`, "Not applicable", "Online search", "1"];
  return candidates.find((v) => (!re || re.test(v)) && v.length >= Math.max(c.min, 0) && (c.max < 0 || v.length <= c.max)) ?? null;
}

/** Styled boxes or sticky headers can sit over the input and eat the click; a DOM click still toggles it. */
async function checkChoice(el: Locator) {
  if (!(await el.check({ timeout: 3_000 }).then(() => true, () => false))) await el.dispatchEvent("click");
}

const PLACEHOLDER_OPTION = /^(|-+.*|select.*|choose.*|please.*|pick.*|\.\.\.|none)$/i;
const PREFERRED_OPTION = /(website|web design|web|design|other|general|inquiry|enquiry|question|information)/i;

/** Pick a non-placeholder option, preferring website/other/general ones. `firstIsPlaceholder`: never keep option 1. */
async function selectSensibleOption(el: Locator, firstIsPlaceholder = false): Promise<boolean> {
  const options = await el.evaluate((node) =>
    Array.from((node as HTMLSelectElement).options).map((o) => ({ value: o.value, text: o.text.trim(), disabled: o.disabled })),
  );
  const usable = options.filter((o, i) => !o.disabled && o.value !== "" && !PLACEHOLDER_OPTION.test(o.text) && !(firstIsPlaceholder && i === 0 && options.length > 1));
  if (usable.length === 0) return false;
  const current = await el.inputValue().catch(() => "");
  if (firstIsPlaceholder && usable.some((o) => o.value === current)) return false;
  const preferred = usable.find((o) => PREFERRED_OPTION.test(o.text));
  const currentIsReal = usable.some((o) => o.value === current);
  if (currentIsReal && (!preferred || preferred.value === current)) return true;
  await el.selectOption((preferred ?? usable[0]).value, { timeout: 3_000 });
  return true;
}

// ── Submitting & confirming ─────────────────────────────────────────────────

async function findSubmit(page: Page, formEl: Locator, form: ContactForm): Promise<Locator | null> {
  if (form.submitSelector) {
    const custom = (await firstVisible(formEl.locator(form.submitSelector)).catch(() => null)) ??
      (await firstVisible(page.locator(form.submitSelector)).catch(() => null));
    // Builders (Webflow) often hand us the layout cell around the button; clicking its centre misses.
    const isButton = custom && (await custom.evaluate((n) => n.matches("button, input, a, [role=button]")).catch(() => true));
    if (custom && isButton) return custom;
    const inner = custom && (await firstVisible(custom.locator("button, input[type=submit], [role=button], a")));
    if (inner) return inner;
  }
  return (
    (await firstVisible(formEl.locator("button[type=submit], input[type=submit]"))) ??
    (await firstVisible(formEl.locator("button:not([type]), button[type=button]").filter({ hasText: /send|submit|contact|get|request|go/i }))) ??
    (await firstVisible(formEl.locator("button:not([type=reset])")))
  );
}

function countMatches(text: string, re: RegExp): number {
  return text.match(re)?.length ?? 0;
}

/** The first line matching `re` that wasn't on the page before (else the first match). */
function newSnippet(before: string, after: string, re: RegExp): string | undefined {
  const seen = new Set(before.split("\n").map((l) => l.trim()));
  const lines = after.split("\n").map((l) => l.trim()).filter((l) => l && countMatches(l, re) > 0);
  const line = lines.find((l) => !seen.has(l)) ?? lines[0];
  return line?.replace(/\s+/g, " ").slice(0, 240);
}

async function bodyText(page: Page): Promise<string> {
  return page.locator("body").innerText({ timeout: 3_000 }).catch(() => "");
}

async function submitAndConfirm(
  page: Page,
  formEl: Locator,
  form: ContactForm,
  values: FormValues,
  dialogs: string[],
  confirmTimeoutMs: number,
): Promise<SubmitResult> {
  const button = await findSubmit(page, formEl, form);
  const beforeUrl = page.url();
  const beforeText = await bodyText(page);
  const beforeSuccess = countMatches(beforeText, SUCCESS_TEXT);
  const beforeErrors = countMatches(beforeText, ERROR_TEXT);
  // Some builders (Wix) only pop a captcha dialog after submit.
  const captchaBefore = (await firstVisible(page.locator(CAPTCHA_WIDGET)).catch(() => null)) !== null;

  const dialogsBefore = dialogs.length;
  const carries = (r: Response) => {
    const body = r.request().postData() ?? "";
    return body.includes(values.email) || body.includes(encodeURIComponent(values.email));
  };
  const posts: Response[] = [];
  page.on("response", (res) => {
    const req = res.request();
    if (req.method() === "POST" && ["document", "xhr", "fetch"].includes(req.resourceType())) posts.push(res);
  });
  // Sites that clear the form as they send it look "invalid" a moment later: a request with our data already left.
  let dataSent = false;
  page.on("request", (req) => {
    const body = req.postData() ?? "";
    const where = req.method() === "GET" ? req.url() : body;
    if (where.includes(values.email) || where.includes(encodeURIComponent(values.email))) dataSent = true;
  });
  // "Email app will open" forms have no backend: submit just navigates to mailto:.
  let mailto = null as string | null;
  page.on("request", (req) => {
    if (req.url().startsWith("mailto:")) mailto ??= decodeURIComponent(req.url().slice(7).split("?")[0]);
  });

  const hasEmail = () => formEl.evaluate((f, e) => Array.from(f.querySelectorAll("input")).some((i) => i.value === e), values.email);
  const emailBefore = await hasEmail().catch(() => false);
  await pause(400, 900);
  if (button) {
    // A sticky header over the button times the real click out; a DOM click still submits.
    // The page navigating away after a real submit also fails both: never throw here, the checks below decide (12-04 double send).
    await button.click({ timeout: 5_000 }).catch(() => button.dispatchEvent("click", undefined, { timeout: 3_000 }).catch(() => {}));
  } else {
    await formEl.evaluate((f) => (f as HTMLFormElement).requestSubmit?.(), undefined, { timeout: 3_000 }).catch(() => {});
  }

  await pause(300, 500);
  if (mailto) return { ok: false, reason: "mailto_form", confirmationText: mailto };

  // HTML5 validation blocked the submit before any request was made.
  // Names of the fields that failed, e.g. "phone (tel)", so a rejected phone can be retried.
  const invalid = await formEl
    .evaluate((f) => {
      if (!(f instanceof HTMLFormElement) || f.noValidate || f.checkValidity()) return null;
      return Array.from(f.elements)
        .filter((e) => e instanceof HTMLInputElement || e instanceof HTMLTextAreaElement || e instanceof HTMLSelectElement)
        .filter((e) => !(e as HTMLInputElement).checkValidity())
        .map((e) => `${(e as HTMLInputElement).name || e.id} (${(e as HTMLInputElement).type})`)
        .join(", ");
    }, undefined, { timeout: 1_000 })
    .catch(() => null);
  if (invalid !== null && posts.length === 0 && !dataSent) {
    await pause(500, 800);
    // Demo/static sites: the JS just clears the form (even says "Thank you") and nothing ever leaves the browser.
    const cleared = emailBefore && !(await hasEmail().catch(() => true));
    if (cleared && !dataSent) return { ok: false, reason: "no_backend", confirmationText: "Form cleared itself without sending anything" };
    if (posts.length === 0 && !dataSent) return { ok: false, reason: "validation", confirmationText: `Browser validation blocked submit: ${invalid}` };
  }

  const deadline = Date.now() + confirmTimeoutMs;
  const nudgeAt = Date.now() + 3_000;
  let nudged = false;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 500));

    // The click went nowhere (overlay ate it, JS button not wired to the form): submit the form directly, once.
    if (!nudged && posts.length === 0 && Date.now() > nudgeAt && (await formEl.isVisible().catch(() => false))) {
      nudged = true;
      await formEl.evaluate((f) => (f as HTMLFormElement).requestSubmit?.(), undefined, { timeout: 2_000 }).catch(() => {});
    }

    const dialog = dialogs.slice(dialogsBefore).find((d) => d.length > 0);
    if (dialog) {
      const success = countMatches(dialog, SUCCESS_TEXT) > 0 && countMatches(dialog, ERROR_TEXT) === 0;
      return { ok: success, reason: success ? undefined : "validation", confirmationText: `Dialog: ${dialog.slice(0, 200)}` };
    }

    if (mailto) return { ok: false, reason: "mailto_form", confirmationText: mailto };
    if (await firstVisible(page.locator(CAPTCHA_CHALLENGE)).catch(() => null)) return { ok: false, reason: "captcha" };
    if (!captchaBefore && (await firstVisible(page.locator(CAPTCHA_WIDGET)).catch(() => null))) return { ok: false, reason: "captcha" };

    const url = page.url();
    if (url !== beforeUrl && SUCCESS_URL.test(new URL(url).pathname + new URL(url).search)) {
      return { ok: true, confirmationText: `Redirected to ${url}` };
    }

    const text = await bodyText(page);
    if (!HUMAN_CHECK.test(beforeText) && HUMAN_CHECK.test(text)) return { ok: false, reason: "captcha", confirmationText: "Human verification after submit" };
    if (countMatches(text, SUCCESS_TEXT) > beforeSuccess) {
      return { ok: true, confirmationText: newSnippet(beforeText, text, SUCCESS_TEXT) ?? "Success message shown" };
    }
    if (countMatches(text, ERROR_TEXT) > beforeErrors) {
      return { ok: false, reason: "validation", confirmationText: newSnippet(beforeText, text, ERROR_TEXT) };
    }

    // Only a POST carrying our data counts: unrelated plugin calls (admin-ajax) fail all the time.
    const failedPost = posts.find((r) => r.status() >= 400 && carries(r));
    if (failedPost) return { ok: false, reason: `http_${failedPost.status()}`, confirmationText: failedPost.url() };

    const formGone = !(await formEl.isVisible().catch(() => false));
    if (formGone && posts.some((r) => r.status() < 400)) return { ok: true, confirmationText: "Form replaced after submit" };
    if (url !== beforeUrl && posts.some((r) => r.status() < 400)) {
      return { ok: true, confirmationText: `Navigated to ${url} after POST` };
    }
  }

  // No visible signal. A 2xx to the form's own action is still good evidence.
  const action = form.action ? safeUrl(form.action, form.pageUrl) : null;
  const okPost = posts.find((r) => r.status() >= 200 && r.status() < 300 && (!action || sameEndpoint(r.url(), action) || carries(r)));
  if (okPost) return { ok: true, confirmationText: `HTTP ${okPost.status()} from ${okPost.url()}` };
  if (!posts.length && !dataSent && emailBefore && !(await hasEmail().catch(() => true))) {
    return { ok: false, reason: "no_backend", confirmationText: "Form cleared itself without sending anything" };
  }
  return { ok: false, reason: posts.length ? "no_confirmation" : "no_request_sent" };
}

function safeUrl(value: string, base: string): string | null {
  try {
    return new URL(value, base).toString();
  } catch {
    return null;
  }
}

function sameEndpoint(a: string, b: string): boolean {
  const strip = (u: string) => u.split(/[?#]/)[0].replace(/\/$/, "");
  return strip(a) === strip(b);
}

async function screenshot(page: Page, leadId: number | undefined): Promise<string> {
  const rel = path.posix.join(SCREENSHOT_DIR, `lead-${leadId ?? "x"}-${Date.now()}.png`);
  await mkdir(path.resolve(process.cwd(), SCREENSHOT_DIR), { recursive: true });
  await page.screenshot({ path: path.resolve(process.cwd(), rel), fullPage: true, timeout: 10_000 });
  return rel;
}
