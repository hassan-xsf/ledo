import "@/lib/load-env";
import assert from "node:assert/strict";
import { describeView, deviceOf, viewSkip, viewSlug } from "./views";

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

// Views: only a real visitor at least 3 minutes after our message counts.
const sent = new Date("2026-11-19T17:00:00Z"), at = (s: number) => sent.getTime() + s * 1000;
assert.equal(viewSkip({}, null, at(600)), "before our message");
assert.equal(viewSkip({}, sent, at(-60)), "before our message");
assert.equal(viewSkip({}, sent, at(12)), "link scan right after our message");
assert.equal(viewSkip({ likelyBot: true, botReason: "datacenter: AS32934" }, sent, at(600)), "datacenter: AS32934");
assert.equal(viewSkip({ botReason: "self" }, sent, at(600)), "self");
assert.equal(viewSkip({ asOrganization: "Palo Alto Networks, Inc" }, sent, at(600)), "scanner network: Palo Alto Networks, Inc");
assert.equal(viewSkip({ asOrganization: "VPN Consumer Tampa, United States of America" }, sent, at(600)).startsWith("scanner"), true);
assert.equal(viewSkip({ asOrganization: "AT&T Enterprises, LLC" }, sent, at(600)), "");
assert.equal(viewSkip({}, sent, at(600)), "");
console.log("view filter checks passed");
