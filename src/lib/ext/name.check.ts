// Run: npx tsx src/lib/ext/name.check.ts
import "@/lib/load-env";
import assert from "node:assert";
import { businessName } from "./index";

assert.equal(businessName({ title: "Landscaping Company | FarWest Landscape | Boise, Idaho" }, "farwestlandscape.net"), "FarWest Landscape");
assert.equal(businessName({ title: "Home | Green Leaf Landscaping" }, "glscapes.com"), "Green Leaf Landscaping");
assert.equal(businessName({ title: "Sterling Landscape - Boise lawn care" }, "sterlinglandscape.com"), "Sterling Landscape");
assert.equal(businessName({ siteName: "Acme Lawns", title: "Welcome" }, "acme.com"), "Acme Lawns");
assert.equal(businessName({}, "bobsyard.com"), "bobsyard");
console.log("ok");
process.exit(0);
