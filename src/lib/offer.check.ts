import "@/lib/load-env";
import assert from "node:assert/strict";
import { leadCode, nicheLabel, pitchVariant, renderPitch, tagLinks } from "./offer";
import { DEFAULT_SETTINGS, renderTemplate } from "./settings";
import { badHook, composeProductDm } from "./social/draft";

const offer = DEFAULT_SETTINGS.offer;
const vars = { firstName: "Mike", niche: "hvac", senderName: "Hassan", businessName: "Cool Air", unsubscribeUrl: "https://x/u/1" };

assert.equal(pitchVariant(10), "A");
assert.equal(pitchVariant(11), "B");
assert.equal(nicheLabel("ac repair"), "AC repair");
assert.equal(nicheLabel("HVAC services"), "HVAC");
assert.equal(nicheLabel("electrician"), "electrical");
assert.equal(nicheLabel(null), "service");

const formA = renderPitch(offer, 10, vars, "form", leadCode("website", 10));
assert.equal(formA.variant, "A");
assert.ok(formA.body.startsWith("Hi Mike, I've contacted a lot of HVAC companies"));
assert.ok(formA.body.includes("kyne.dev/contact") && formA.body.includes(`https://quotes.kyne.dev/${leadCode("website", 10)}\n`) && formA.body.includes(`https://posts.kyne.dev/${leadCode("website", 10)}\n`));
assert.ok(formA.body.endsWith("Hassan"));
assert.equal(formA.subject, "Cool Air, quote replies and job posts");

const chatB = renderPitch(offer, 11, { ...vars, firstName: "there" }, "chat", leadCode("social", 11));
assert.ok(chatB.body.startsWith("Hi there, two things I keep seeing with HVAC companies"));
assert.ok(chatB.body.includes("just reply here.") && !chatB.body.includes("kyne.dev/contact"));

assert.ok(renderPitch(offer, 11, vars, "email", "w11").body.endsWith("Don't want to hear from me again? https://x/u/1"));
// DMs: the AI line replaces the greeting, the pitch keeps going from its first sentence.
const dm = composeProductDm("saw the rooftop unit swap you posted in Plano, clean install.", chatB.body);
assert.ok(dm.startsWith("Hey!\n\nSaw the rooftop unit swap you posted in Plano, clean install.\n\nTwo things I keep seeing with HVAC companies:"));
assert.ok(renderTemplate(offer.comment, { hook: "Great work on the Memphis install." }).startsWith("Great work on the Memphis install. I built a tool"));
// Pitch links carry the lead ref; other links and already-tagged ones are left alone.
assert.ok(chatB.body.includes(`https://quotes.kyne.dev/${leadCode("social", 11)}`) && !chatB.body.includes("kyne.dev\n"));
assert.equal(tagLinks("see https://posts.kyne.dev. or https://quotes.kyne.dev/", "s5"), "see https://posts.kyne.dev/s5. or https://quotes.kyne.dev/s5");
assert.equal(tagLinks("https://quotes.kyne.dev/?r=w1 https://kyne.dev/contact https://posts.kyne.dev/pricing", "w2"), "https://quotes.kyne.dev/?r=w1 https://kyne.dev/contact https://posts.kyne.dev/pricing");
// Codes: 4 lowercase chars, unique per lead and kind, not the id in plain sight.
const codes = new Set<string>();
for (let id = 1; id <= 60_000; id++) for (const k of ["website", "social"] as const) codes.add(leadCode(k, id));
assert.equal(codes.size, 120_000);
assert.ok([...codes].every((c) => /^[a-z0-9]{4}$/.test(c)));
assert.equal(leadCode("website", 839_807).length, 4);
console.log("offer checks passed");
assert.ok(badHook("I’m sorry, but I can’t help with that"));
assert.ok(badHook("I'm sorry, but I can't generate that comment without knowing the project"));
assert.ok(badHook("Saw your podcast with @jusue_roofing_ on roofing tips"));
assert.ok(!badHook("Saw the 5 zone ductless install you posted, nice work"));
console.log("hook checks passed");
