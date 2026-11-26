import "@/lib/load-env";
import assert from "node:assert/strict";
import type { LeadCard } from "@/lib/ext";
import { queueOrder } from "@/lib/ext";
import { DEFAULT_SETTINGS } from "@/lib/settings";
import { viewFollowUpDue } from "@/lib/social/sent";
import { wantsViewFollowUp } from "./index";
import { renderFollowUp } from "./templates";

/** Self-check for the demo-view follow-up:  npx tsx src/lib/outreach/follow-up.check.ts */

const lead = { status: "contacted" as const, followUpQueuedAt: null, primaryEmail: "mike@oak.com", emails: ["mike@oak.com"] };
assert.ok(wantsViewFollowUp(lead));
assert.ok(wantsViewFollowUp({ ...lead, primaryEmail: null })); // form-contacted, email known
assert.ok(!wantsViewFollowUp({ ...lead, primaryEmail: null, emails: [] })); // form only, no email
assert.ok(!wantsViewFollowUp({ ...lead, followUpQueuedAt: new Date() })); // never twice
for (const status of ["replied", "won", "lost", "suppressed", "paused", "demo_ready", "handoff"] as const) assert.ok(!wantsViewFollowUp({ ...lead, status }));

const t = { id: 7, businessName: "Oak Tree Care", demoUrl: "https://oak.kyne.dev", niche: null, address: null, primaryEmail: "mike@oak.com", emails: [] };
const fresh = renderFollowUp(t, DEFAULT_SETTINGS);
assert.equal(fresh.subject, "Your Oak Tree Care demo");
assert.ok(fresh.body.startsWith("Hi Mike,") && fresh.body.includes("https://oak.kyne.dev") && /\?\n\n/.test(fresh.body));
assert.ok(!/\d{3}[ -]?\d{3}/.test(fresh.body.replace(/https?:\S+/g, ""))); // no phone number
// Never tell them we saw them open it.
for (const t of [fresh.body, DEFAULT_SETTINGS.followUpTemplate.social]) assert.ok(!/noticed|saw you|checked out|had a look/i.test(t));
assert.equal(renderFollowUp(t, DEFAULT_SETTINGS, "Redesigned website for Oak").subject, "Re: Redesigned website for Oak");
assert.equal(renderFollowUp(t, DEFAULT_SETTINGS, "RE: hi").subject, "RE: hi");

assert.ok(viewFollowUpDue({ status: "contacted", viewFollowUp: "due" }));
assert.ok(!viewFollowUpDue({ status: "contacted", viewFollowUp: "sent" }));
assert.ok(!viewFollowUpDue({ status: "replied", viewFollowUp: "due" }));

type C = Pick<LeadCard, "viewedDemo" | "draftReady"> & { id: number };
const cards: C[] = [{ id: 1, draftReady: false }, { id: 2, draftReady: true }, { id: 3, draftReady: true, viewedDemo: true }];
assert.deepEqual([...cards].sort(queueOrder).map((c) => c.id), [3, 2, 1]);

console.log("follow-up checks passed");
