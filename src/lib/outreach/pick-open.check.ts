import assert from "node:assert/strict";
import { pickOpen } from "./timezone";

// 15:00 UTC in November: 10 in New York, 9 in Chicago, 7 in Los Angeles. Window 9-17.
const now = new Date("2026-11-27T15:00:00Z");
const limits = { sendWindowStartHour: 9, sendWindowEndHour: 17 };
const ny = (id: number) => ({ id, address: "1 Main St, Miami, FL 33155" });
const la = (id: number) => ({ id, address: "5 High St, Portland, OR 97201" });
const tx = (id: number) => ({ id, address: "12 Oak St, Austin, TX 78701" });
const pool = [la(1), la(2), ny(3), tx(4), la(5), ny(6)];
const r = pickOpen(pool, now, limits, 2);
assert.deepEqual(r.batch.map((l) => l.id), [3, 4]); // open ones, in queue order, up to room
assert.deepEqual(r.spare.map((l) => l.id), [6]); // open but over room: back for the next run
assert.deepEqual(r.closed.map((l) => l.id), [1, 2, 5]); // too early in LA
assert.equal(pickOpen([la(1)], now, limits, 10).batch.length, 0);
console.log("pick-open checks passed");
