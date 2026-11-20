import "@/lib/load-env";
import assert from "node:assert/strict";
import { describeView, deviceOf, socialViewSkip, viewSlug } from "./views";

/** Self-check for demo-view parsing:  npx tsx src/lib/builder/views.check.ts */

const iphone = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1";
const edge = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0";
const android = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";
assert.equal(deviceOf(iphone), "iPhone Safari");
assert.equal(deviceOf(edge), "Windows Edge");
assert.equal(deviceOf(android), "Android Chrome");
assert.equal(deviceOf(""), "unknown device");

assert.equal(viewSlug({ slug: "Sophora-Landscape" }), "sophora-landscape");
assert.equal(viewSlug({ host: "sophora.kyne.dev" }), "sophora");
assert.equal(viewSlug({}), "");

assert.equal(
  describeView({ city: "Austin", regionCode: "TX", region: "Texas", asOrganization: "Comcast", userAgent: iphone }),
  "Demo opened from Austin, TX (Comcast) on iPhone Safari",
);
assert.equal(describeView({ likelyBot: true, botReason: "datacenter AS8075", asOrganization: "Microsoft" }), "Demo opened by a link scanner (Microsoft)");
assert.equal(describeView({ likelyBot: true, botReason: "self", country: "PK" }), "Demo opened by you (PK)");
assert.equal(describeView({ country: "US" }), "Demo opened from US on unknown device");

console.log("views checks passed");

// Social views: only a real visitor at least 2 minutes after our DM counts.
const sent = new Date("2026-11-19T17:00:00Z"), at = (s: number) => sent.getTime() + s * 1000;
assert.equal(socialViewSkip({}, null, at(600)), "before our DM");
assert.equal(socialViewSkip({}, sent, at(12)), "link preview right after our DM");
assert.equal(socialViewSkip({ likelyBot: true, botReason: "datacenter: AS32934" }, sent, at(600)), "datacenter: AS32934");
assert.equal(socialViewSkip({ botReason: "self" }, sent, at(600)), "self");
assert.equal(socialViewSkip({}, sent, at(600)), "");
