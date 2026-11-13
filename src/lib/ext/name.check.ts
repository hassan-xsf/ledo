// Run: npx tsx src/lib/ext/name.check.ts
import "@/lib/load-env";
import assert from "node:assert";
import { businessName, signAs, signerName } from "./index";

assert.equal(businessName({ title: "Landscaping Company | FarWest Landscape | Boise, Idaho" }, "farwestlandscape.net"), "FarWest Landscape");
assert.equal(businessName({ title: "Home | Green Leaf Landscaping" }, "glscapes.com"), "Green Leaf Landscaping");
assert.equal(businessName({ title: "Sterling Landscape - Boise lawn care" }, "sterlinglandscape.com"), "Sterling Landscape");
assert.equal(businessName({ siteName: "Acme Lawns", title: "Welcome" }, "acme.com"), "Acme Lawns");
assert.equal(businessName({}, "bobsyard.com"), "bobsyard");
assert.equal(signAs("Hassan here from Kyne.dev.\n\nThanks,\nHassan", "Hassan", "Areeba"), "Areeba here from Kyne.dev.\n\nThanks,\nAreeba");
assert.equal(signAs("Hassaan's shop", "Hassan", "Areeba"), "Hassaan's shop");
assert.equal(signerName("areeba", "Hassan"), "Areeba");
console.log("ok");
process.exit(0);
