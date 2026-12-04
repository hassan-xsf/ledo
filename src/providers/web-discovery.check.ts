import "@/lib/load-env";
import assert from "node:assert/strict";
import { businessNameFromTitle, homepageOf, looksLikeTrade } from "./web-discovery";

/** Self-check for web-search discovery:  npx tsx src/providers/web-discovery.check.ts */

assert.equal(businessNameFromTitle("Fernandez Landscapes - Houston TX Landscaping | Lawn Care"), "Fernandez Landscapes");
assert.equal(businessNameFromTitle("Fernandez Landscapes: #1 Landscaping Services in Houston, Texas"), "Fernandez Landscapes");
assert.equal(businessNameFromTitle("Hogue Landscape Services: Houston Landscaping Company ..."), "Hogue Landscape Services");
assert.equal(businessNameFromTitle("Home | Hogue Landscape"), "Hogue Landscape");
assert.equal(businessNameFromTitle("Landscape Design", "www.newroots.com"), "Newroots");
assert.equal(businessNameFromTitle("Welcome"), "");
assert.equal(homepageOf("https://hoguels.com/services/", "Hogue"), "https://hoguels.com");
assert.equal(homepageOf("https://x.com/blog/2024/best-landscapers", "Hogue"), null);
assert.equal(homepageOf("https://site.com/", "10 Best Landscapers in Houston"), null);
assert.equal(homepageOf("https://caihouston.org/", "CAI"), null);
assert.ok(looksLikeTrade("Roofer Dallas", "", "thedallasroofers.com"));
assert.ok(looksLikeTrade("Certified Air Care", "", "certifiedaircare.com"));
assert.ok(looksLikeTrade("Bradham Brothers", "Heating and air conditioning in Charleston", "bradhambrothers.com"));
assert.ok(!looksLikeTrade("Time in Portland, Oregon, United States now", "Exact time now", "time.is"));
assert.ok(!looksLikeTrade("Boston MA Wedding Photography", "", "bkbandco.com"));
assert.ok(!looksLikeTrade("104.5 Latino Hits San Antonio TX", "Escucha en vivo", "listaradio.com"));
assert.ok(!looksLikeTrade("ГДЗ по английскому Starlight 6", "", "angl-gdz.ru"));
console.log("web discovery: all checks passed");
