import type { CheerioAPI } from "cheerio";
import type { Element } from "domhandler";
import type { ContactForm, ContactFormField, ContactFormFieldRole } from "@/lib/types";
import { absoluteUrl, ancestors, cleanText } from "./html";

const SKIP_INPUT_TYPES = new Set(["hidden", "submit", "button", "reset", "image"]);

const HONEYPOT_RE =
  /honeypot|_gotcha|^hp[-_]|[-_]hp$|\[hp\]|bot[-_]?field|^ak_hp|leave[-_ ]?(this[-_ ]?)?(field[-_ ]?)?(blank|empty)|ohnohoney|nospam|^fax_only|^your-website-url$/i;

/** id/class/action fragments of forms that are not contact forms. */
const NOT_CONTACT_RE = /search|login|log-in|signin|sign-in|register|signup|sign-up|checkout|cart|payment|password|comment/i;

/** Ordered: first match wins. Tested against name/id/label/placeholder/autocomplete. */
const ROLE_RULES: [ContactFormFieldRole, RegExp][] = [
  ["email", /e-?mail/],
  ["phone", /phone|\btel\b|mobile|\bcell/],
  ["unknown", /address|street|\bcity\b|\bzip|postal|\bstate\b/],
  ["first_name", /first|\bfname|given/],
  ["last_name", /\blast\b|last[-_ ]?name|\blname|surname|family/],
  ["company", /company|business|organi[sz]ation|\borg\b/],
  ["website", /website|\burl\b|web[-_ ]?site|\bsite\b/],
  ["subject", /subject|topic|regarding/],
  ["message", /message|comment|enquiry|inquiry|question|details|describe|description|project|how can we help|tell us/],
  ["name", /name/],
];

const CONSENT_RE = /consent|agree|privacy|terms|gdpr|accept|permission|opt[-_ ]?in/;

/** Escape a value for use inside a double-quoted CSS attribute selector. */
function attrValue(value: string): string {
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

function idSelector(id: string): string {
  return /^-?[A-Za-z_][\w-]*$/.test(id) ? `#${id}` : `[id=${attrValue(id)}]`;
}

function isUnique($: CheerioAPI, selector: string): boolean {
  try {
    return $(selector).length === 1;
  } catch {
    return false;
  }
}

/** Structural selector like "#main > div:nth-of-type(2) > form:nth-of-type(1)". */
function pathSelector($: CheerioAPI, el: Element): string {
  const parts: string[] = [];
  let node: Element | null = el;
  while (node && node.type === "tag") {
    const id = node !== el ? $(node).attr("id") : undefined;
    if (id && isUnique($, idSelector(id))) {
      parts.unshift(idSelector(id));
      break;
    }
    if (node.name === "body" || node.name === "html") {
      parts.unshift(node.name);
      break;
    }
    const index = $(node).parent().children(node.name).index(node) + 1;
    parts.unshift(`${node.name}:nth-of-type(${Math.max(index, 1)})`);
    node = node.parent?.type === "tag" ? node.parent : null;
  }
  return parts.join(" > ");
}

/** A selector that matches only `el`: #id, then the given candidates, then a DOM path. */
function uniqueSelector($: CheerioAPI, el: Element, candidates: string[] = []): string {
  const id = $(el).attr("id");
  if (id && isUnique($, idSelector(id))) return idSelector(id);
  for (const sel of candidates) if (isUnique($, sel)) return sel;
  return pathSelector($, el);
}

function stripLabel(text: string): string {
  return cleanText(text).replace(/\s*[*:]+\s*$/, "").replace(/\s*\(required\)\s*$/i, "").trim();
}

function fieldLabel($: CheerioAPI, el: Element, form: Element): string | undefined {
  const $el = $(el);
  const id = $el.attr("id");
  if (id) {
    const forLabel = $(form).find(`label[for=${attrValue(id)}]`).first();
    const text = forLabel.length ? stripLabel(forLabel.text()) : "";
    if (text) return text;
  }
  const aria = $el.attr("aria-label");
  if (aria?.trim()) return stripLabel(aria);
  const labelledBy = $el.attr("aria-labelledby");
  if (labelledBy) {
    const text = stripLabel(labelledBy.split(/\s+/).map((ref) => $(idSelector(ref)).text()).join(" "));
    if (text) return text;
  }
  const wrapping = $el.closest("label");
  if (wrapping.length) {
    const clone = wrapping.clone();
    clone.find("input, textarea, select, option").remove();
    const text = stripLabel(clone.text());
    if (text) return text;
  }
  const placeholder = $el.attr("placeholder");
  if (placeholder?.trim()) return stripLabel(placeholder);
  // A bare sibling label: <label>Name</label><input>, or <input type=checkbox><label>I agree</label>.
  const type = $el.attr("type");
  const sibling = type === "checkbox" || type === "radio" ? $el.next() : $el.prev();
  if (sibling.is("label:not([for])") && !sibling.find("input, textarea, select").length) {
    return stripLabel(sibling.text()) || undefined;
  }
  return undefined;
}

export function inferRole(type: string, hints: string): ContactFormFieldRole {
  const hay = hints.toLowerCase().replace(/[_\[\]]+/g, " ");
  if (type === "checkbox") return CONSENT_RE.test(hay) ? "consent" : "unknown";
  if (type === "email") return "email";
  if (type === "tel") return "phone";
  if (type === "url") return "website";
  // Free-text boxes are the message unless they're clearly an address.
  if (type === "textarea") return /address/.test(hay) && !/message|comment/.test(hay) ? "unknown" : "message";
  for (const [role, re] of ROLE_RULES) {
    if (!re.test(hay)) continue;
    return role === "message" && type === "select" ? "unknown" : role;
  }
  return "unknown";
}

function isHoneypot($: CheerioAPI, el: Element, form: Element): boolean {
  const $el = $(el);
  const name = $el.attr("name") ?? "";
  const id = $el.attr("id") ?? "";
  if (HONEYPOT_RE.test(name) || HONEYPOT_RE.test(id)) return true;
  if ($el.attr("tabindex") === "-1" && $el.attr("autocomplete") === "off" && !$el.attr("required")) return true;
  for (const node of [el, ...ancestors(el, 6)]) {
    if (node === form) break;
    const style = ($(node).attr("style") ?? "").replace(/\s+/g, "").toLowerCase();
    const cls = $(node).attr("class") ?? "";
    if (/display:none|visibility:hidden/.test(style) || $(node).attr("aria-hidden") === "true") return true;
    if (/gform_validation_container|honeypot|hp-field|screen-reader-response/.test(cls)) return true;
  }
  return false;
}

function isRequired($: CheerioAPI, el: Element, label: string | undefined, rawLabel: string): boolean {
  const $el = $(el);
  if ($el.attr("required") !== undefined || $el.attr("aria-required") === "true") return true;
  if (/(^|\s)(required|wpcf7-validates-as-required|gfield_contains_required)(\s|$)/.test($el.attr("class") ?? "")) {
    return true;
  }
  return /\*\s*$/.test(rawLabel) || /\(required\)/i.test(label ?? "");
}

/** Raw label text (before stripping "*"), to detect required markers. */
function rawLabelText($: CheerioAPI, el: Element, form: Element): string {
  const id = $(el).attr("id");
  const forLabel = id ? $(form).find(`label[for=${attrValue(id)}]`).first() : null;
  if (forLabel?.length) return cleanText(forLabel.text());
  const wrapping = $(el).closest("label");
  return wrapping.length ? cleanText(wrapping.clone().children("input, textarea, select").remove().end().text()) : "";
}

function extractFields($: CheerioAPI, form: Element, formSelector: string): ContactFormField[] {
  const fields: ContactFormField[] = [];
  const seenGroups = new Set<string>();

  $(form)
    .find("input, textarea, select")
    .each((_, el) => {
      const $el = $(el);
      const tag = el.name;
      const type = tag === "input" ? ($el.attr("type") ?? "text").toLowerCase() : tag;
      if (SKIP_INPUT_TYPES.has(type) || $el.attr("disabled") !== undefined) return;
      if (isHoneypot($, el, form)) return;

      const name = $el.attr("name") || undefined;
      const isGroup = (type === "radio" || type === "checkbox") && !!name && $(form).find(`[name=${attrValue(name)}]`).length > 1;
      if (isGroup && name) {
        if (seenGroups.has(name)) return;
        seenGroups.add(name);
      }

      const label = fieldLabel($, el, form);
      const hints = [name, $el.attr("id"), label, $el.attr("placeholder"), $el.attr("autocomplete")].filter(Boolean).join(" ");
      const field: ContactFormField = {
        selector: isGroup && name
          ? `${formSelector} [name=${attrValue(name)}]`
          : uniqueSelector($, el, name ? [`${formSelector} [name=${attrValue(name)}]`] : []),
        name,
        label,
        type,
        required: isRequired($, el, label, rawLabelText($, el, form)),
        role: inferRole(type, hints),
      };

      if (tag === "select") {
        field.options = $el
          .find("option")
          .toArray()
          .filter((o) => ($(o).attr("value") ?? $(o).text()).trim() !== "")
          .map((o) => cleanText($(o).text()))
          .filter(Boolean);
      } else if (isGroup && name) {
        field.options = $(form)
          .find(`[name=${attrValue(name)}]`)
          .toArray()
          .map((o) => fieldLabel($, o, form) ?? $(o).attr("value") ?? "")
          .filter(Boolean);
      }
      fields.push(field);
    });
  return fields;
}

const CAPTCHA_PATTERNS: [string, RegExp][] = [
  ["hcaptcha", /hcaptcha/i],
  ["turnstile", /cf-turnstile|data-turnstile-sitekey|challenges\.cloudflare\.com\/turnstile/i],
  ["recaptcha", /g-recaptcha|grecaptcha|google\.com\/recaptcha|recaptcha\.net|wpcf7-recaptcha|recaptcha/i],
];

/**
 * reCAPTCHA with nothing for a person to tick (v3 / invisible): the site scores the visit itself, so the bot just
 * submits. A widget rendered later by JS is still caught at send time (hasVisibleCaptcha in outreach/form.ts).
 */
export const PASSIVE_RECAPTCHA = "recaptcha-v3";

/** Captcha on the form itself, or a captcha script loaded on the page (e.g. reCAPTCHA v3). */
function detectCaptcha($: CheerioAPI, form: Element): string | undefined {
  const formHtml = $.html(form);
  for (const [type, re] of CAPTCHA_PATTERNS) {
    if (!re.test(formHtml)) continue;
    const checkbox = $(form).find('div.g-recaptcha:not([data-size="invisible" i]), iframe[src*="recaptcha"][src*="/anchor"]:not([src*="size=invisible"])');
    return type === "recaptcha" && !checkbox.length ? PASSIVE_RECAPTCHA : type;
  }
  if (/data-sitekey/i.test(formHtml)) return "unknown";
  const scripts = $("script[src]")
    .toArray()
    .map((s) => $(s).attr("src") ?? "")
    .join(" ");
  for (const [type, re] of CAPTCHA_PATTERNS) if (re.test(scripts)) return type === "recaptcha" ? PASSIVE_RECAPTCHA : type;
  if ($(form).find('[name*="captcha" i], [class*="captcha" i]').length) return "other";
  // Wix forms ask a bot to "confirm you're human" after submit, every time we've tried.
  if (/wix\.com/i.test($('meta[name="generator" i]').attr("content") ?? "")) return "wix";
  return undefined;
}

function submitSelector($: CheerioAPI, form: Element, formSelector: string): string | undefined {
  const $form = $(form);
  const submit = $form
    .find('button[type="submit" i], input[type="submit" i], input[type="image" i]')
    .add($form.find("button:not([type])"))
    .first()
    .get(0);
  if (!submit) return undefined;
  const type = $(submit).attr("type");
  const candidates = [
    type ? `${formSelector} ${submit.name}[type=${attrValue(type)}]` : `${formSelector} ${submit.name}:not([type])`,
  ];
  return uniqueSelector($, submit, candidates);
}

function formSelector($: CheerioAPI, form: Element): string {
  const $form = $(form);
  const candidates: string[] = [];
  const action = $form.attr("action");
  if (action) candidates.push(`form[action=${attrValue(action)}]`);
  const name = $form.attr("name");
  if (name) candidates.push(`form[name=${attrValue(name)}]`);
  return uniqueSelector($, form, candidates);
}

/** True if the fields look like a contact form: a message box plus a way to reply. */
function looksLikeContactForm(fields: ContactFormField[]): boolean {
  const hasMessage = fields.some((f) => f.role === "message" || f.type === "textarea");
  const hasContact = fields.some((f) => ["email", "phone", "name", "first_name", "last_name"].includes(f.role));
  return hasMessage && hasContact;
}

/** Every contact-looking <form> on a page. */
export function detectContactForms($: CheerioAPI, pageUrl: string): ContactForm[] {
  const forms: ContactForm[] = [];
  $("form").each((_, form) => {
    const $form = $(form);
    const ident = [$form.attr("id"), $form.attr("class"), $form.attr("action"), $form.attr("name"), $form.attr("role")].join(" ");
    if (NOT_CONTACT_RE.test(ident) && !/contact|quote|estimate/i.test(ident)) return;
    if ($form.find('input[type="password" i], input[type="search" i]').length) return;

    const selector = formSelector($, form);
    const fields = extractFields($, form, selector);
    if (!looksLikeContactForm(fields)) return;

    const captchaType = detectCaptcha($, form);
    const method = ($form.attr("method") ?? "get").toLowerCase();
    forms.push({
      pageUrl,
      selector,
      action: absoluteUrl($form.attr("action"), pageUrl) ?? pageUrl,
      method,
      fields,
      submitSelector: submitSelector($, form, selector),
      hasCaptcha: !!captchaType && captchaType !== PASSIVE_RECAPTCHA,
      captchaType,
    });
  });
  return forms;
}

function formScore(form: ContactForm): number {
  const path = new URL(form.pageUrl).pathname.toLowerCase();
  let score = form.hasCaptcha ? 0 : 20;
  if (/contact/.test(path)) score += 6;
  else if (/quote|estimate/.test(path)) score += 4;
  if (form.fields.some((f) => f.role === "message")) score += 3;
  if (form.fields.some((f) => f.role === "email")) score += 3;
  if (form.submitSelector) score += 2;
  if (form.fields.length > 12) score -= 3;
  return score;
}

/** Best form to submit: no captcha, on a contact page, with message + email fields. */
export function pickBestForm(forms: ContactForm[]): ContactForm | null {
  let best: ContactForm | null = null;
  let bestScore = -Infinity;
  for (const form of forms) {
    const score = formScore(form);
    if (score > bestScore) {
      best = form;
      bestScore = score;
    }
  }
  return best;
}
