import assert from "node:assert/strict";
import { leadTimeZone, localHour } from "./timezone";

assert.equal(leadTimeZone("8360 La Salle Blvd Local A, Detroit, MI 48206"), "America/New_York");
assert.equal(leadTimeZone("1059 Water St, Tampa, FL 33602, USA"), "America/New_York");
assert.equal(leadTimeZone("12 Oak St, Austin, TX 78701"), "America/Chicago");
assert.equal(leadTimeZone("5 High St, Portland, OR 97201"), "America/Los_Angeles");
assert.equal(leadTimeZone("5 High St, Leeds LS1 4AB, UK"), "Europe/London");
assert.equal(leadTimeZone("1348 NE 62nd St"), null);
assert.equal(leadTimeZone(null), null);
// 15:00 UTC in November: 9 in Chicago, 7 in Los Angeles, 15 in London.
const t = new Date("2026-11-12T15:00:00Z");
assert.equal(localHour(t, "America/Chicago"), 9);
assert.equal(localHour(t, "America/Los_Angeles"), 7);
assert.equal(localHour(t, "Europe/London"), 15);
console.log("timezone checks passed");
