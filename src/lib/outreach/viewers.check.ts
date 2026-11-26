import "@/lib/load-env";
import assert from "node:assert/strict";
import { DEFAULT_SETTINGS } from "@/lib/settings";
import { checkViewerMessage, tidyViewerMessage, viewerSignals, viewerTemplate, waNumber, whenSent } from "./viewers";

/** Self-check for the viewed-demo follow-up:  npx tsx src/lib/outreach/viewers.check.ts */

assert.equal(waNumber("(512) 555-0134"), "15125550134");
assert.equal(waNumber("+1 512-555-0134"), "15125550134");
assert.equal(waNumber("+44 20 7946 0958"), "442079460958");
assert.equal(waNumber("555-0134"), null);
assert.equal(waNumber(null), null);

// Calendar days in Chicago: 14 h earlier the same Chicago day is "earlier today", across midnight it's "yesterday".
const now = Date.parse("2026-11-26T22:00:00Z"); // 4 pm Chicago
assert.equal(whenSent(new Date("2026-11-26T15:00:00Z"), now), "earlier today");
assert.equal(whenSent(new Date("2026-11-26T03:00:00Z"), now), "yesterday"); // 9 pm Chicago the day before
assert.equal(whenSent(new Date("2026-11-23T18:00:00Z"), now), "on Monday");
assert.equal(whenSent(new Date("2026-11-12T18:00:00Z"), now), "on Nov 12");

const url = "https://oak-demo.kyne.dev";
const ok = `Hi there,\n\nHassan from Kyne.dev here, we sent you a new site by contact form yesterday:\n\n${url}\n\nWant me to swap in photos of your own jobs?\n\nHassan`;
assert.equal(checkViewerMessage(ok, url, "Hassan"), null);
assert.equal(checkViewerMessage(ok.replace(url, ""), url, "Hassan"), "demo link missing");
assert.equal(checkViewerMessage(ok.replace(/\n\nHassan$/, ""), url, "Hassan"), "no sign-off (cut short?)");
assert.equal(checkViewerMessage(ok.replace("?", "."), url, "Hassan"), "no question");
assert.equal(checkViewerMessage(ok.replace("Hi there,", "Hi there, I saw you opened the demo."), url, "Hassan"), "says we saw them open it");
assert.equal(checkViewerMessage(ok.replace("Hi there,", "Hi there, noticed you checked it out."), url, "Hassan"), "says we saw them open it");
assert.equal(checkViewerMessage(ok.replace("own jobs", "own jobs for free"), url, "Hassan"), "pushy wording");
assert.equal(checkViewerMessage(ok.replace("new site by", "new site - by"), url, "Hassan"), "dash in text");

assert.equal(tidyViewerMessage(`"Hi Ben,  \nI sent it.  \n${url}  \nWant it?  \nHassan"`), `Hi Ben,\n\nI sent it.\n\n${url}\n\nWant it?\n\nHassan`);

const ctx = { business: "Oak Tree Care", firstName: null, niche: null, city: null, details: [], demoUrl: url, via: "contact form yesterday", sameThread: false };
const t = viewerTemplate(ctx, DEFAULT_SETTINGS);
assert.equal(checkViewerMessage(t, url, DEFAULT_SETTINGS.sender.name), null);
assert.ok(t.includes("by contact form yesterday"));
assert.equal(checkViewerMessage(viewerTemplate({ ...ctx, sameThread: true }, DEFAULT_SETTINGS), url, DEFAULT_SETTINGS.sender.name), null);

const iphone = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) Version/18.1 Mobile/15E148 Safari/604.1";
const views = [
  { at: new Date(now - 2 * 3_600_000), data: { userAgent: iphone } },
  { at: new Date(now - 30 * 3_600_000), data: {} },
];
const sig = viewerSignals(views, { whatsapp: "15125550134", instagram: "https://instagram.com/oak", facebook: null, via: "contact form on Monday" }, now);
assert.ok(sig[0].startsWith("Best move: WhatsApp") && sig[0].includes("Use their Instagram"));
assert.ok(sig.some((x) => x.startsWith("Opened it 2 times over 2 days")));
assert.ok(sig.includes("Still fresh: send it now."));
assert.ok(sig.includes("On a phone: keep it short."));
assert.ok(sig.some((x) => x.startsWith("Came back on another day")));
assert.ok(viewerSignals(views.slice(1), { whatsapp: null, instagram: null, facebook: "fb", via: "email" }, now)[0].startsWith("Best move: message their Facebook"));

console.log("viewer checks passed");
