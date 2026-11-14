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
console.log("form failure checks passed");
process.exit(0);
