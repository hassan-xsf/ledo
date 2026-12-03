import "@/lib/load-env";
import assert from "node:assert/strict";
import { nicheLabel, pitchVariant, renderPitch } from "./offer";
import { DEFAULT_SETTINGS, renderTemplate } from "./settings";
import { composeProductDm } from "./social/draft";

const offer = DEFAULT_SETTINGS.offer;
const vars = { firstName: "Mike", niche: "hvac", senderName: "Hassan", businessName: "Cool Air", unsubscribeUrl: "https://x/u/1" };

assert.equal(pitchVariant(10), "A");
assert.equal(pitchVariant(11), "B");
assert.equal(nicheLabel("ac repair"), "AC repair");
assert.equal(nicheLabel("HVAC services"), "HVAC");
assert.equal(nicheLabel("electrician"), "electrical");
assert.equal(nicheLabel(null), "service");

const formA = renderPitch(offer, 10, vars, "form");
assert.equal(formA.variant, "A");
assert.ok(formA.body.startsWith("Hi Mike, I've contacted a lot of HVAC companies"));
assert.ok(formA.body.includes("kyne.dev/contact") && formA.body.includes("https://quotes.kyne.dev") && formA.body.includes("https://posts.kyne.dev"));
assert.ok(formA.body.endsWith("Hassan"));
assert.equal(formA.subject, "Cool Air, quote replies and job posts");

const chatB = renderPitch(offer, 11, { ...vars, firstName: "there" }, "chat");
assert.ok(chatB.body.startsWith("Hi there, two things I keep seeing with HVAC companies"));
assert.ok(chatB.body.includes("just reply here.") && !chatB.body.includes("kyne.dev/contact"));

assert.ok(renderPitch(offer, 11, vars, "email").body.endsWith("Don't want to hear from me again? https://x/u/1"));
// DMs: the AI line replaces the greeting, the pitch keeps going from its first sentence.
const dm = composeProductDm("saw the rooftop unit swap you posted in Plano, clean install.", chatB.body);
assert.ok(dm.startsWith("Hey!\n\nSaw the rooftop unit swap you posted in Plano, clean install.\n\nTwo things I keep seeing with HVAC companies:"));
assert.ok(renderTemplate(offer.comment, { hook: "Great work on the Memphis install." }).startsWith("Great work on the Memphis install. I built a tool"));
console.log("offer checks passed");
