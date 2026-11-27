import type { ContactForm, FormValues } from "./types";

/**
 * Fill a lead's contact form for a person to finish (captcha + Send are theirs).
 * Runs inside the page via chrome.scripting.executeScript, so it must stay self-contained:
 * no imports, nothing outside this function body. Role rules mirror src/lib/outreach/form.ts.
 * Never touches captchas, never submits. Returns how many fields it filled.
 */
export function fillContactForm(form: ContactForm, values: FormValues): { filled: number; found: boolean } {
  const visible = (el: Element) => {
    const r = el.getBoundingClientRect();
    const st = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && st.visibility !== "hidden" && st.display !== "none";
  };
  const q = (root: ParentNode, sel: string): Element[] => {
    try {
      return [...root.querySelectorAll(sel)];
    } catch {
      return [];
    }
  };
  const firstVisible = (els: Element[]) => els.find(visible) ?? null;

  const formEl =
    firstVisible(q(document, form.selector)) ?? firstVisible(q(document, "form:has(textarea)")) ?? firstVisible(q(document, "form:has(input[type=email])"));
  if (!formEl) return { filled: 0, found: false };

  type Ctl = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
  const labelOf = (el: Ctl) => {
    const lab = (el.id ? document.querySelector(`label[for="${CSS.escape(el.id)}"]`) : null) ?? el.closest("label");
    return [lab?.textContent, el.getAttribute("aria-label"), el.getAttribute("placeholder"), el.name, el.id].filter(Boolean).join(" ").replace(/\s+/g, " ");
  };
  const typeOf = (el: Ctl) => (el.tagName === "TEXTAREA" ? "textarea" : el.tagName === "SELECT" ? "select" : (el.getAttribute("type") ?? "text").toLowerCase());
  const isRequired = (el: Ctl) => el.required || el.getAttribute("aria-required") === "true";

  const inferRole = (text: string, type: string) => {
    const t = text.toLowerCase();
    if (type === "email" || /e-?mail/.test(t)) return "email";
    if (type === "tel" || /phone|mobile|cell|tel\b|telephone/.test(t)) return "phone";
    if (type === "checkbox" && /consent|agree|privacy|terms|gdpr|accept|permission/.test(t)) return "consent";
    if (type === "textarea" || /message|comment|enquiry|inquiry|question|details|description|how can we help/.test(t)) return "message";
    if (/first.?name|fname|given/.test(t)) return "first_name";
    if (/last.?name|lname|surname|family/.test(t)) return "last_name";
    if (/company|business|organi[sz]ation/.test(t)) return "company";
    if (/address|street|zip|postal|postcode/.test(t)) return "unknown";
    if (type === "url" || /web\s?site|\burl\b/.test(t)) return "website";
    if (/subject|topic|regarding/.test(t)) return "subject";
    if (/name/.test(t)) return "name";
    return "unknown";
  };
  const byRole: Record<string, string | undefined> = {
    name: values.name, first_name: values.firstName, last_name: values.lastName, email: values.email, phone: values.phone,
    company: values.company, website: values.website, subject: values.subject, message: values.message,
  };
  const fallback = (text: string, type: string) => {
    const t = text.toLowerCase();
    if (type === "number") return "1";
    if (type === "date") return new Date().toISOString().slice(0, 10);
    if (type === "textarea") return values.message;
    if (/zip|postal|postcode/.test(t) && values.zip) return values.zip;
    if (/hear|refer|source|find us/.test(t)) return "Online search";
    if (/service|interest|project|help/.test(t)) return "Website";
    return "N/A";
  };

  // React/Vue/Wix inputs ignore a plain .value write; go through the native setter and fire the events they listen to.
  const setValue = (el: Ctl, v: string) => {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    el.focus();
    Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(el, v);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
    el.dispatchEvent(new Event("blur", { bubbles: true }));
  };
  const check = (el: HTMLInputElement) => {
    if (!el.checked) el.click();
    return true;
  };
  const PLACEHOLDER = /^(|-+.*|select.*|choose.*|please.*|pick.*|\.\.\.|none)$/i;
  const PREFERRED = /(website|web design|web|design|other|general|inquiry|enquiry|question|information)/i;
  const pickOption = (el: HTMLSelectElement) => {
    const usable = [...el.options].filter((o) => !o.disabled && o.value !== "" && !PLACEHOLDER.test(o.text.trim()));
    if (!usable.length) return false;
    const pick = usable.find((o) => PREFERRED.test(o.text)) ?? usable[0];
    if (el.value !== pick.value) setValue(el, pick.value);
    return true;
  };

  const done = new Set<Element>();
  /** `role` from the scraper, or null to infer. `force` = fill even if optional and unidentified. */
  const fill = (el: Ctl, role: string | null, required: boolean): boolean => {
    if (done.has(el)) return false;
    const type = typeOf(el);
    if (["hidden", "submit", "button", "file", "reset", "image", "password"].includes(type)) return false;
    // Captcha response fields and honeypots are never ours.
    if (/captcha|recaptcha|turnstile/i.test(`${el.name} ${el.id} ${el.className}`)) return false;
    const text = labelOf(el);
    const r = !role || role === "unknown" ? inferRole(text, type) : role;
    let ok = false;
    if (type === "checkbox") ok = (r === "consent" || required) && check(el as HTMLInputElement);
    else if (type === "radio") {
      const group = q(el.form ?? formEl, `input[type=radio][name="${CSS.escape(el.name)}"]`) as HTMLInputElement[];
      ok = required && !group.some((g) => g.checked) && check(el as HTMLInputElement);
    } else if (type === "select") ok = (required || r !== "unknown") && pickOption(el as HTMLSelectElement);
    else {
      if (el.value.trim()) return false;
      const v = byRole[r] ?? (required ? fallback(text, type) : undefined);
      if (v) (setValue(el, v), (ok = true));
    }
    if (ok) done.add(el);
    return ok;
  };

  let filled = 0;
  // 1. The fields the scraper found, by selector, then by name inside the form, then anywhere on the page.
  for (const f of form.fields) {
    const byName = f.name ? q(formEl, `[name="${CSS.escape(f.name)}"]`) : [];
    const el = (firstVisible(q(formEl, f.selector)) ?? firstVisible(byName) ?? firstVisible(q(document, f.selector))) as Ctl | null;
    if (!el) {
      // Styled consent boxes hide the real input.
      const hidden = (byName[0] ?? q(formEl, f.selector)[0]) as HTMLInputElement | undefined;
      if (f.role === "consent" && hidden?.type === "checkbox" && !hidden.checked) (hidden.click(), filled++);
      continue;
    }
    if (fill(el, f.role, f.required || isRequired(el))) filled++;
  }
  // 2. Everything else visible in the form that we can identify, plus required fields we can't.
  for (const el of q(formEl, "input, textarea, select") as Ctl[]) {
    if (visible(el) && fill(el, null, isRequired(el))) filled++;
  }
  // 3. aria-required groups of radio/checkbox pills: pick the first if none is chosen.
  for (const g of q(formEl, "[aria-required=true]:not(input):not(textarea):not(select)")) {
    const opts = q(g, "input[type=radio], input[type=checkbox]") as HTMLInputElement[];
    if (opts.length && !opts.some((o) => o.checked)) (opts[0].click(), filled++);
  }
  (formEl as HTMLElement).scrollIntoView({ block: "center", behavior: "smooth" });
  return { filled, found: true };
}

/** Page → panel when a filled form looks sent. */
export type FormSent = { type: "ledo-form-sent"; leadId: number; how: "text" | "form_gone" | "navigated" };

/**
 * Runs in the form's page after Fill (isolated world). Self-contained: no imports.
 * After the person presses their Send, reports the form as sent when new thank-you text shows, the form disappears,
 * or the page navigates away. The panel then shows a short "Looks sent" countdown they can cancel, so a false hit
 * costs one click. Text regex mirrors SUCCESS_TEXT in src/lib/outreach/form.ts.
 */
export function watchFormSent(leadId: number, selector: string): void {
  const w = window as unknown as { __ledoForm?: AbortController };
  w.__ledoForm?.abort(); // a second Fill replaces the first watcher
  const ac = new AbortController();
  w.__ledoForm = ac;
  setTimeout(() => ac.abort(), 30 * 60_000);

  const SUCCESS = /thank(s| you)|received|we('|’)?ll be in touch|we will (be in touch|get back|contact)|get back to you|message (has been |was )?sent|successfully|submitted/gi;
  const hits = () => (document.body?.innerText.match(SUCCESS) ?? []).length;
  const visible = (el: Element) => el.isConnected && el.getClientRects().length > 0;
  const all = (s: string) => {
    try {
      return [...document.querySelectorAll(s)];
    } catch {
      return [];
    }
  };
  const formEl = [selector, "form:has(textarea)", "form:has(input[type=email])"].map((s) => all(s).find(visible)).find(Boolean) ?? null;
  const base = hits();
  let watching = false;
  const report = (how: FormSent["how"]) => {
    if (ac.signal.aborted) return;
    ac.abort();
    chrome.runtime.sendMessage({ type: "ledo-form-sent", leadId, how } satisfies FormSent).catch(() => {});
  };
  // Their Send: a submit event, or a click on a button in the form or labelled like one (Wix keeps it outside the <form>).
  const onSend = (e: Event) => {
    if (e.type === "click") {
      const b = (e.target as Element).closest?.("button, input[type=submit], input[type=button], [role=button], a");
      if (!b || !(formEl?.contains(b) || /send|submit|contact|request|get|book/i.test(b.textContent || (b as HTMLInputElement).value || ""))) return;
    }
    if (watching) return;
    watching = true;
    const until = Date.now() + 30_000;
    const tick = () => {
      if (ac.signal.aborted) return;
      if (hits() > base) return report("text");
      if (formEl && !visible(formEl)) return report("form_gone");
      if (Date.now() < until) setTimeout(tick, 500);
      else watching = false; // nothing happened (captcha rejected it?): the next press watches again
    };
    setTimeout(tick, 500);
  };
  document.addEventListener("submit", onSend, { capture: true, signal: ac.signal });
  document.addEventListener("click", onSend, { capture: true, signal: ac.signal });
  window.addEventListener("pagehide", () => watching && report("navigated"), { signal: ac.signal });
}
