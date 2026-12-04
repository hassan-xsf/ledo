import "@/lib/load-env";
import assert from "node:assert/strict";
import { attach, byDay, groupBy, tally, verdict, type Pitched } from "./campaign";

const lead = (id: number, kind: Pitched["kind"], extra: Partial<Pitched> = {}): Pitched => ({
  ref: `${kind === "website" ? "w" : "s"}${id}`, leadId: id, kind, name: `Biz ${id}`, variant: id % 2 === 0 ? "A" : "B",
  channel: kind === "website" ? "form" : "instagram", niche: "HVAC", sentAt: new Date("2026-12-04T14:00:00Z"),
  repliedAt: null, replyCategory: null, won: false, viewedAt: null, watched: false, formAt: null, purchase: false,
  domain: kind === "website" ? `biz${id}.com` : null, phone: null, ...extra,
});

const leads = [lead(2, "website"), lead(3, "website", { phone: "(512) 555-0103" }), lead(4, "website", { name: "Cool Air LLC" }), lead(5, "social", { repliedAt: new Date("2026-12-05T10:00:00Z"), replyCategory: "interested" })];
const at = new Date("2026-12-05T09:00:00Z");
const { unmatched } = attach(leads, {
  visits: [{ ref: "w2", viewedAt: at, watched: true }, { ref: "w999", viewedAt: at, watched: false }],
  contacts: [
    { ref: "w2", at, name: "a", business: null, contact: "x@y.com", purchase: true }, // by ref
    { ref: null, at, name: "b", business: null, contact: "+1 512 555 0103", purchase: false }, // by phone
    { ref: null, at, name: "c", business: "Cool Air, LLC", contact: "c@gmail.com", purchase: false }, // by name
    { ref: null, at, name: "d", business: null, contact: "owner@biz2.com", purchase: false }, // by domain (already has a form)
    { ref: null, at, name: "e", business: "Nobody", contact: "e@gmail.com", purchase: false },
  ],
});
assert.deepEqual(unmatched.map((u) => u.name), ["e"]);
const t = tally(leads);
assert.deepEqual(t, { reached: 4, opened: 3, watched: 1, responded: 4, interested: 4, purchases: 1 });
assert.equal(leads[1]!.viewedAt, at); // a form counts as an open
const ch = groupBy(leads, (l) => l.channel);
assert.equal(ch[0]!.key, "form");
assert.equal(ch[0]!.A.reached, 2);
assert.deepEqual(byDay(leads).map((d) => [d.day, d.sentA, d.sentB, d.opened, d.responded]), [["2026-12-05", 0, 0, 3, 4], ["2026-12-04", 2, 2, 0, 0]]);

assert.equal(verdict({ n: 10, k: 5 }, { n: 40, k: 1 }).leader, null);
assert.equal(verdict({ n: 200, k: 20 }, { n: 200, k: 5 }).sure, 95);
assert.equal(verdict({ n: 200, k: 7 }, { n: 200, k: 6 }).sure, null);
assert.equal(verdict({ n: 200, k: 6 }, { n: 200, k: 7 }).leader, "B");
console.log("campaign checks passed");
