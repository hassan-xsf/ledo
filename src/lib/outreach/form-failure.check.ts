import "@/lib/load-env";
import assert from "node:assert/strict";
import { load } from "cheerio";
import { detectContactForms } from "@/lib/scraper/forms";
import { isPermanentFormFailure } from "./index";

for (const r of ["captcha", "no_fields_filled", "validation", "http_400", "http_403"]) assert.ok(isPermanentFormFailure(r), r);
for (const r of ["form_not_found", "no_confirmation", "no_request_sent", "http_500", "error: Timeout", "mailto_form", undefined]) assert.ok(!isPermanentFormFailure(r), String(r));

const form = `<form><input name="name"><input type="email" name="email"><textarea name="message"></textarea><button>Send</button></form>`;
const wix = detectContactForms(load(`<head><meta name="generator" content="Wix.com Website Builder"></head><body>${form}</body>`), "https://a.com/contact");
assert.equal(wix[0]?.captchaType, "wix");
const plain = detectContactForms(load(`<body>${form}</body>`), "https://a.com/contact");
assert.equal(plain[0]?.hasCaptcha, false);
const withForm = (inner: string, head = "") =>
  detectContactForms(load(`<head>${head}</head><body>${form.replace("<button>", `${inner}<button>`)}</body>`), "https://a.com/contact")[0];
// v3 script / invisible badge: nothing to tick, bot may send. A checkbox widget still needs a person.
assert.deepEqual([withForm("", '<script src="https://www.google.com/recaptcha/api.js?render=KEY"></script>')?.hasCaptcha, withForm("")?.captchaType], [false, undefined]);
assert.equal(withForm('<div class="g-recaptcha" data-sitekey="k" data-size="invisible"></div>')?.hasCaptcha, false);
assert.equal(withForm('<div class="g-recaptcha" data-sitekey="k"></div>')?.hasCaptcha, true);
assert.equal(withForm('<div class="h-captcha" data-sitekey="k"></div>')?.hasCaptcha, true);
console.log("form failure checks passed");
process.exit(0);
