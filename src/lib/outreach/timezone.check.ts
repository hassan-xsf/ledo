import assert from "node:assert/strict";
import { inSendWindow, isSunday, leadTimeZone, localHour } from "./timezone";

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
// Sunday 2026-11-29 15:00 UTC: Sunday 10:00 in New York, blocked; Monday is open.
const sun = new Date("2026-11-29T15:00:00Z");
assert.equal(isSunday(sun, "America/New_York"), true);
assert.equal(inSendWindow(sun, { sendWindowStartHour: 9, sendWindowEndHour: 17 }, "America/New_York"), false);
assert.equal(inSendWindow(new Date("2026-11-30T15:00:00Z"), { sendWindowStartHour: 9, sendWindowEndHour: 17 }, "America/New_York"), true);
// Monday 02:00 UTC is still Sunday evening in Los Angeles.
assert.equal(isSunday(new Date("2026-11-30T02:00:00Z"), "America/Los_Angeles"), true);
console.log("sunday checks passed");
// No address: Eastern, not the UTC worker clock. 14:00 UTC = 9:00 EST (open), 13:00 UTC = 8:00 (closed).
assert.equal(inSendWindow(new Date("2026-12-04T14:00:00Z"), { sendWindowStartHour: 9, sendWindowEndHour: 17 }, null), true);
assert.equal(inSendWindow(new Date("2026-12-04T13:00:00Z"), { sendWindowStartHour: 9, sendWindowEndHour: 17 }, null), false);
