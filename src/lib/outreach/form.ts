import { mkdir } from "node:fs/promises";
import path from "node:path";
import { chromium, type Browser, type Locator, type Page, type Response } from "playwright";
import { env } from "@/lib/env";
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
  /** Failure reason, or "dry_run". e.g. captcha, form_not_found, validation, no_confirmation, http_500 */
  reason?: string;
  /** Relative to the project root, e.g. "screenshots/lead-12-1730000000000.png". */
  screenshotPath?: string;
  /** The success text / signal we saw. */
  confirmationText?: string;
}

const SCREENSHOT_DIR = "screenshots";
const SUCCESS_TEXT = /(thank(s| you)|received|we('|’)?ll be in touch|we will (be in touch|get back|contact)|get back to you|message (has been |was )?sent|successfully|success|submitted)/gi;
const ERROR_TEXT = /(this field is required|is required|required field|please (enter|fill|provide|complete|select|correct)|invalid|is not valid|there (was|is) (a problem|an error)|error (occurred|sending)|failed to send|could not be sent)/gi;
const SUCCESS_URL = /(thank|success|confirm|submitted|sent|received)/i;
const CAPTCHA_WIDGET =
  '.g-recaptcha:not([data-size="invisible"]), .h-captcha, .cf-turnstile, iframe[src*="recaptcha/api2/anchor"]:not([src*="size=invisible"]), iframe[src*="hcaptcha.com"], iframe[src*="challenges.cloudflare.com"]';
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

  const formEl = await locateForm(page, form);
  if (!formEl) return { ok: false, reason: "form_not_found" };
  await formEl.scrollIntoViewIfNeeded().catch(() => {});

  if (await hasVisibleCaptcha(formEl)) return { ok: false, reason: "captcha" };

  const filled = (await fillKnownFields(page, formEl, form.fields, values)) + (await fillMissingRequired(formEl, values));
  if (filled === 0) return { ok: false, reason: "no_fields_filled" };

  if (dryRun) return { ok: true, reason: "dry_run", confirmationText: `Filled ${filled} field(s); not submitted (dry run)` };

  return submitAndConfirm(page, formEl, form, dialogs, opts.confirmTimeoutMs ?? 15_000);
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
  for (const selector of candidates) {
    const found = await firstVisible(page.locator(selector)).catch(() => null);
    if (found) return found;
  }
  return null;
}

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
}

/** Fill each scraped field by role. Returns how many were filled. */
async function fillKnownFields(page: Page, formEl: Locator, fields: ContactFormField[], values: FormValues): Promise<number> {
  let filled = 0;
  for (const field of fields) {
    const el = (await firstVisible(formEl.locator(field.selector)).catch(() => null)) ??
      (await firstVisible(page.locator(field.selector)).catch(() => null));
    if (!el) {
      // Styled consent boxes often hide the real input; anything else hidden is a honeypot.
      if (field.role === "consent" && (await checkHidden(page.locator(field.selector).first()))) filled++;
      continue;
    }
    const meta = await readMeta(el);
    const required = field.required || meta.required;
    // Optional fields the scraper couldn't identify are left alone.
    if (field.role === "unknown" && !required) continue;
    const role = field.role === "unknown"
      ? inferRole(`${field.label ?? ""} ${field.name ?? ""} ${meta.label} ${meta.name}`, meta)
      : field.role;
    if (await fillElement(el, meta, role, values, required)) filled++;
    await pause();
  }
  return filled;
}

async function checkHidden(el: Locator): Promise<boolean> {
  const isCheckbox = await el.evaluate((n) => (n as HTMLInputElement).type === "checkbox").catch(() => false);
  if (!isCheckbox) return false;
  return el.check({ force: true, timeout: 3_000 }).then(() => true, () => false);
}

/** Fill visible required controls the scraper didn't list (or we couldn't match). Returns how many. */
async function fillMissingRequired(formEl: Locator, values: FormValues): Promise<number> {
  let filled = 0;
  const required = formEl.locator("input[required], textarea[required], select[required], [aria-required=true]");
  const count = Math.min(await required.count(), 30);
  for (let i = 0; i < count; i++) {
    const el = required.nth(i);
    if (!(await el.isVisible().catch(() => false))) continue;
    const meta = await readMeta(el);
    const isChoice = meta.type === "checkbox" || meta.type === "radio";
    if (!isChoice && meta.value.trim() !== "") continue;
    if (meta.type === "radio" && (await radioGroupChecked(el))) continue;
    if (meta.type === "checkbox" && (await el.isChecked().catch(() => false))) continue;
    const role = inferRole(`${meta.label} ${meta.name}`, meta);
    if (await fillElement(el, meta, role, values, true)) filled++;
    await pause(80, 200);
  }
  return filled;
}

async function radioGroupChecked(el: Locator): Promise<boolean> {
  return el
    .evaluate((n) => {
      const r = n as HTMLInputElement;
      const scope = r.form ?? document;
      return !!scope.querySelector(`input[type=radio][name="${CSS.escape(r.name)}"]:checked`);
    })
    .catch(() => false);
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
    };
  });
}

/** Guess a role from label/name text and input type. */
export function inferRole(text: string, meta: Pick<FieldMeta, "tag" | "type">): ContactFormFieldRole {
  const t = text.toLowerCase();
  if (meta.type === "email" || /e-?mail/.test(t)) return "email";
  if (meta.type === "tel" || /phone|mobile|cell|tel\b|telephone/.test(t)) return "phone";
  if (meta.type === "checkbox" && /consent|agree|privacy|terms|gdpr|accept|permission/.test(t)) return "consent";
  if (meta.tag === "textarea" || /message|comment|enquiry|inquiry|question|details|description|how can we help/.test(t)) return "message";
  if (/first.?name|fname|given/.test(t)) return "first_name";
  if (/last.?name|lname|surname|family/.test(t)) return "last_name";
  if (/company|business|organi[sz]ation/.test(t)) return "company";
  // "Job Site Address", "Zip": not a website, and not ours to fill with real data.
  if (/address|street|zip|postal|postcode/.test(t)) return "unknown";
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

/** A plausible answer for a required field we can't identify. */
function fallbackValue(meta: FieldMeta, text: string, values: FormValues): string {
  const t = text.toLowerCase();
  if (meta.type === "number") return "1";
  if (meta.type === "date") return new Date().toISOString().slice(0, 10);
  if (meta.tag === "textarea") return values.message;
  if (/hear|refer|source|find us/.test(t)) return "Online search";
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
    await el.check({ timeout: 3_000 }).catch(() => el.click({ timeout: 3_000 }));
    return true;
  }
  if (meta.type === "radio") {
    if (!required) return false;
    await el.check({ timeout: 3_000 });
    return true;
  }
  if (meta.tag === "select") return selectSensibleOption(el);

  const value = valueForRole(role, values) ?? (required ? fallbackValue(meta, `${meta.label} ${meta.name}`, values) : null);
  if (!value) return false;

  await el.click({ timeout: 3_000 }).catch(() => {});
  if (value.length > 80 || meta.tag === "textarea") {
    await el.fill(value, { timeout: 5_000 });
  } else {
    await el.fill("", { timeout: 5_000 });
    await el.pressSequentially(value, { delay: 15 + Math.random() * 25 });
  }
  // Some sites reformat (phone masks); make sure something landed.
  if (!(await el.inputValue().catch(() => value))) await el.fill(value);
  return true;
}

const PLACEHOLDER_OPTION = /^(|-+.*|select.*|choose.*|please.*|pick.*|\.\.\.|none)$/i;
const PREFERRED_OPTION = /(website|web design|web|design|other|general|inquiry|enquiry|question|information)/i;

/** Pick a non-placeholder option, preferring website/other/general ones. */
async function selectSensibleOption(el: Locator): Promise<boolean> {
  const options = await el.evaluate((node) =>
    Array.from((node as HTMLSelectElement).options).map((o) => ({ value: o.value, text: o.text.trim(), disabled: o.disabled })),
  );
  const usable = options.filter((o) => !o.disabled && o.value !== "" && !PLACEHOLDER_OPTION.test(o.text));
  if (usable.length === 0) return false;
  const current = await el.inputValue().catch(() => "");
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
    if (custom) return custom;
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
  dialogs: string[],
  confirmTimeoutMs: number,
): Promise<SubmitResult> {
  const button = await findSubmit(page, formEl, form);
  const beforeUrl = page.url();
  const beforeText = await bodyText(page);
  const beforeSuccess = countMatches(beforeText, SUCCESS_TEXT);
  const beforeErrors = countMatches(beforeText, ERROR_TEXT);

  const dialogsBefore = dialogs.length;
  const posts: Response[] = [];
  page.on("response", (res) => {
    const req = res.request();
    if (req.method() === "POST" && ["document", "xhr", "fetch"].includes(req.resourceType())) posts.push(res);
  });

  await pause(400, 900);
  if (button) {
    await button.click({ timeout: 5_000 });
  } else {
    await formEl.evaluate((f) => (f as HTMLFormElement).requestSubmit?.(), undefined, { timeout: 3_000 });
  }

  // HTML5 validation blocked the submit before any request was made.
  const invalid = await formEl
    .evaluate((f) => (f instanceof HTMLFormElement ? !f.noValidate && !f.checkValidity() : false), undefined, { timeout: 1_000 })
    .catch(() => false);
  if (invalid && posts.length === 0) {
    await pause(500, 800);
    if (posts.length === 0) return { ok: false, reason: "validation", confirmationText: "Browser validation blocked submit" };
  }

  const deadline = Date.now() + confirmTimeoutMs;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 500));

    const dialog = dialogs.slice(dialogsBefore).find((d) => d.length > 0);
    if (dialog) {
      const success = countMatches(dialog, SUCCESS_TEXT) > 0 && countMatches(dialog, ERROR_TEXT) === 0;
      return { ok: success, reason: success ? undefined : "validation", confirmationText: `Dialog: ${dialog.slice(0, 200)}` };
    }

    if (await firstVisible(page.locator(CAPTCHA_CHALLENGE)).catch(() => null)) return { ok: false, reason: "captcha" };

    const url = page.url();
    if (url !== beforeUrl && SUCCESS_URL.test(new URL(url).pathname + new URL(url).search)) {
      return { ok: true, confirmationText: `Redirected to ${url}` };
    }

    const text = await bodyText(page);
    if (countMatches(text, SUCCESS_TEXT) > beforeSuccess) {
      return { ok: true, confirmationText: newSnippet(beforeText, text, SUCCESS_TEXT) ?? "Success message shown" };
    }
    if (countMatches(text, ERROR_TEXT) > beforeErrors) {
      return { ok: false, reason: "validation", confirmationText: newSnippet(beforeText, text, ERROR_TEXT) };
    }

    const failedPost = posts.find((r) => r.status() >= 400);
    if (failedPost) return { ok: false, reason: `http_${failedPost.status()}`, confirmationText: failedPost.url() };

    const formGone = !(await formEl.isVisible().catch(() => false));
    if (formGone && posts.some((r) => r.status() < 400)) return { ok: true, confirmationText: "Form replaced after submit" };
    if (url !== beforeUrl && posts.some((r) => r.status() < 400)) {
      return { ok: true, confirmationText: `Navigated to ${url} after POST` };
    }
  }

  // No visible signal. A 2xx to the form's own action is still good evidence.
  const action = form.action ? safeUrl(form.action, form.pageUrl) : null;
  const okPost = posts.find((r) => r.status() >= 200 && r.status() < 300 && (!action || sameEndpoint(r.url(), action)));
  if (okPost) return { ok: true, confirmationText: `HTTP ${okPost.status()} from ${okPost.url()}` };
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
