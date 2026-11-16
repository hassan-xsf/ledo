import assert from "node:assert/strict";
import { pickEmailSlot } from "./email-slot";

const min = 60_000;
const now = 1_000 * min;
// 40 SMTP / 15 Gmail over 150 min: gaps of 3.75 and 10 min.
const smtp = (sent: number, agoMin: number) => ({ via: "smtp" as const, cap: 40, sent, last: agoMin < 0 ? 0 : now - agoMin * min });
const gmail = (sent: number, agoMin: number) => ({ via: "mailbox" as const, cap: 15, sent, last: agoMin < 0 ? 0 : now - agoMin * min });

assert.deepEqual(pickEmailSlot([smtp(0, -1), gmail(0, -1)], now), { via: "smtp" });
// Both free: the smaller share used goes first (2/40 < 1/15).
assert.deepEqual(pickEmailSlot([smtp(2, 60), gmail(1, 60)], now), { via: "smtp" });
assert.deepEqual(pickEmailSlot([smtp(10, 60), gmail(1, 60)], now), { via: "mailbox" });
// SMTP in its gap, Gmail free.
assert.deepEqual(pickEmailSlot([smtp(1, 2), gmail(1, 11)], now), { via: "mailbox" });
// Both in their gap: wait for the sooner one (SMTP frees in 2.75 min).
assert.deepEqual(pickEmailSlot([smtp(1, 1), gmail(1, 5)], now), { via: null, capped: false, waitMin: 3 });
// A full sender is skipped; all full = capped.
assert.deepEqual(pickEmailSlot([smtp(40, 60), gmail(3, 60)], now), { via: "mailbox" });
assert.deepEqual(pickEmailSlot([smtp(40, 60), gmail(15, 60)], now), { via: null, capped: true });
// A manual send ignores the gap but not the cap.
assert.deepEqual(pickEmailSlot([smtp(1, 1), gmail(1, 1)], now, true), { via: "smtp" });
assert.deepEqual(pickEmailSlot([smtp(40, 1), gmail(15, 1)], now, true), { via: null, capped: true });
console.log("email slot checks passed");
