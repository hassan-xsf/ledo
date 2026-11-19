// Run: npx tsx src/lib/scraper/site-audit.check.ts
import assert from "node:assert";
import { auditSite, copyrightYear } from "./site-audit";

const now = new Date("2026-11-19T00:00:00Z");
const filler = "We mow lawns, trim hedges and clean up yards across the county. ".repeat(5);
const codes = (a: ReturnType<typeof auditSite>) => a!.issues.map((i) => i.code).sort();

const old = auditSite(
  {
    url: "http://bobslawn.com/",
    html: `<html><head><title>Home</title><meta name="generator" content="Microsoft FrontPage 6.0"></head>
      <body><center><table><tr><td><table><tr><td><font face="Arial">${filler}</font><font>Call (512) 555-0134</font><font>x</font></td></tr></table></td></tr></table></center>
      <p>Copyright © 2009 - 2014 Bob's Lawn</p></body></html>`,
  },
  false,
  now,
)!;
assert.deepEqual(codes(old), ["discontinued_tool", "generic_title", "legacy_markup", "no_https", "no_viewport", "old_copyright"].sort());
assert.equal(old.score, 100);
assert.equal(old.issues[0].code, "no_viewport");
assert.ok(old.issues.find((i) => i.code === "old_copyright")?.text.includes("© 2014"));

const modern = auditSite(
  {
    url: "https://greenleaf.com/",
    html: `<html><head><title>Green Leaf Landscaping | Austin TX</title><meta name="viewport" content="width=device-width, initial-scale=1">
      <meta name="generator" content="WordPress 6.6.2"></head>
      <body><h1>New patio showroom coming soon</h1><p>${filler}</p><a href="tel:+15125550134">(512) 555-0134</a>
      <footer>© <span id="y">2019</span> Green Leaf<script>y.textContent=new Date().getFullYear()</script></footer></body></html>`,
  },
  undefined,
  now,
)!;
assert.deepEqual(modern.issues, []);
assert.equal(modern.score, 0);

// A JS shell with no viewport is still judged on structure, but not on copy it doesn't render.
const shell = auditSite({ url: "https://x.com/", html: `<html><head><title>X</title></head><body><div id="root"></div>© 2015</body></html>` }, undefined, now);
assert.deepEqual(codes(shell), ["no_viewport"]);

const weebly = auditSite(
  {
    url: "https://acme.com/",
    html: `<html><head><title>Acme</title><meta name="viewport" content="width=device-width"><script src="//cdn2.editmysite.com/js/site/main.js"></script></head><body>${filler} Lorem ipsum dolor sit amet.</body></html>`,
  },
  undefined,
  now,
)!;
assert.deepEqual(codes(weebly), ["basic_builder", "placeholder_text"]);
assert.ok(weebly.score < old.score && weebly.score > modern.score);

// Regressions from real leads.
// Duda ships initial-scale without device-width and still fits the phone; a fixed pixel width doesn't.
const duda = auditSite({ url: "https://d.com/", html: `<html><head><title>D Tree Co</title><meta name="viewport" content="initial-scale=1, minimum-scale=1, maximum-scale=5, viewport-fit=cover"></head><body>${filler}</body></html>` }, undefined, now);
assert.deepEqual(codes(duda), []);
const fixed = auditSite({ url: "https://f.com/", html: `<html><head><title>F Co</title><meta name="viewport" content="width=980, initial-scale=1"></head><body>${filler}</body></html>` }, undefined, now);
assert.deepEqual(codes(fixed), ["no_viewport"]);
// SiteGround bot wall, parked and suspended pages aren't the business's site.
assert.equal(auditSite({ url: "http://l.com/", html: `<html><head><link rel="icon" href="data:;"><meta http-equiv="refresh" content="0;/.well-known/sgcaptcha/?r=%2F"></meta></head></html>` }, false, now), null);
assert.equal(auditSite({ url: "https://p.com/", html: `<html><head><title>Domain Parked</title><script src="/js/jquery-1.12.4.min.js"></script></head><body>To reactivate your website please call 559-553-5000</body></html>` }, undefined, now), null);
// Square Online: JS fills the title, and it isn't Weebly to the owner.
const square = auditSite({ url: "https://s.com/", html: `<html><head><title></title><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="generator" content="Square Online"><script src="https://cdn3.editmysite.com/app/website/js/runtime.js"></script></head><body><div id="app"></div></body></html>` }, undefined, now)!;
assert.deepEqual(codes(square), ["basic_builder"]);
assert.ok(square.issues[0].text.includes("Square Online"));
// iPhones auto-link plain phone numbers and Wix adds tel: links after render, so no tap-to-call claim.
const plainPhone = auditSite({ url: "https://b.com/", html: `<html><head><title>Bob's Trees</title><meta name="viewport" content="width=device-width"></head><body>${filler} Call (757) 575-8440</body></html>` }, undefined, now);
assert.deepEqual(codes(plainPhone), []);

assert.equal(copyrightYear("Copyright © 2017 Acme. All rights reserved"), 2017);
assert.equal(copyrightYear("© 2005-2023 Acme"), 2023);
assert.equal(copyrightYear("© Bob's Lawn, serving Austin since 1998"), null);
assert.equal(copyrightYear("© 2035 by Acme. Proudly created with Wix.com"), 2035);

console.log("ok");
process.exit(0);
