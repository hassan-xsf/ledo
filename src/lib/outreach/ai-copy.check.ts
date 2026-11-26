import "@/lib/load-env";
import assert from "node:assert/strict";
import { DEFAULT_SETTINGS, renderTemplate } from "@/lib/settings";
import { extractJson } from "@/providers/ai";
import { checkDraft, tidyDraft } from "./ai-copy";

const vars = {
  firstName: "Mike", businessName: "Oak Tree Care", demoUrl: "https://oak-tree-care.kyne.dev", senderName: "Hassan",
  senderCompany: "Kyne.dev", senderEmail: "hello@kyne.dev", senderWhatsapp: "+92 348 0326113", unsubscribeUrl: "",
};
const render = (t: { subject: string; body: string }) => [renderTemplate(t.subject, vars), renderTemplate(t.body, vars)] as const;

// The default templates must pass the same rules as AI drafts.
const [es, withUnsubscribe] = render(DEFAULT_SETTINGS.emailTemplate);
const eb = withUnsubscribe.replace(/\n\nDon't want.*$/s, "");
assert.equal(checkDraft("email", es, eb, vars), null);
const [fs, formDefault] = render(DEFAULT_SETTINGS.formTemplate);
assert.equal(checkDraft("form", fs, formDefault, vars), null);
assert.equal(tidyDraft("form", formDefault, vars), formDefault);
// Fixture for the edge cases below (the old default form copy), so they don't move with the template wording.
const fb = renderTemplate(`Hi there,

{{senderName}} here from {{senderCompany}}. I was looking at your website and put together a redesigned version of the {{businessName}} site, built from your services, business details and reviews.

Here it is: {{demoUrl}}

You can reach me at {{senderEmail}}, or if text or WhatsApp is easier, leave your number and I'll message you there.

Would you like me to set it up as your new site?

Thanks,
{{senderName}}`, vars);
for (const t of [DEFAULT_SETTINGS.emailTemplate, DEFAULT_SETTINGS.formTemplate]) assert.ok(!t.body.includes("{{senderWhatsapp}}"));

assert.equal(checkDraft("form", fs, fb.replace(vars.demoUrl, ""), vars), "demo URL missing");
assert.equal(checkDraft("form", fs, `${fb}\nWhatsApp me on +92 348 0326113`, vars), "sender WhatsApp number in text");
assert.equal(checkDraft("form", fs, fb.replace(vars.senderEmail, "me"), vars), "sender email missing");
assert.equal(checkDraft("email", es, `${eb}\nhttps://kyne.dev`, vars), "more than one link");
assert.equal(checkDraft("email", es, `${eb}\nIt's FREE`, vars), "spammy wording");
assert.equal(checkDraft("email", "OAK TREE CARE site", eb, { ...vars, businessName: "OAK TREE CARE" }), null);
// The site audit's own issue text ("isn't on HTTPS") must not read as shouting.
assert.equal(checkDraft("email", es, eb.replace("Here it is", "Your site isn't on HTTPS yet, so I made this"), vars), null);
// The text/WhatsApp offer replaces the old phone number, so a draft without it falls back.
assert.equal(checkDraft("form", fs, fb.replace(/, or if text or WhatsApp.*?there/, ""), vars), "text/WhatsApp offer missing");
// tidyDraft repairs a one-paragraph form draft: greeting, link and question on their own, offer, contact line and sign-off added.
const wall = `Hi there, Hassan from Kyne.dev here. I built a demo for you: ${vars.demoUrl} It's up anytime. Would you like me to set it up as your new site?`;
const fixed = tidyDraft("form", wall, vars);
assert.equal(fixed, `Hi there,\n\nHassan from Kyne.dev here. I built a demo for you:\n\n${vars.demoUrl}\n\nIt's up anytime.\n\nIf text or WhatsApp is easier, share your number and I'll message you there.\n\nYou can reach me at hello@kyne.dev.\n\nWould you like me to set it up as your new site?\n\nHassan`);
assert.equal(checkDraft("form", fs, fixed, vars), null);
assert.equal(tidyDraft("form", fixed, vars), fixed);
assert.equal(tidyDraft("form", fb, vars), fb);
// Signed before the contact line: one sign-off, at the end.
const twice = tidyDraft("form", "Hi Mike,\n\nI built https://oak-tree-care.kyne.dev for you. Text or WhatsApp is fine too.\n\nWant it?\n\nHassan\n\nReach me at hello@kyne.dev", vars);
assert.equal(twice.match(/Hassan/g)?.length, 1);
assert.ok(twice.endsWith("hello@kyne.dev\n\nHassan"));
assert.ok(tidyDraft("form", formDefault.replace(/\?\n\nHassan$/, "? Hassan"), vars).endsWith("new site?\n\nHassan"));
assert.ok(tidyDraft("form", fb.replace(/^Hi [^\n]*\n\n/, "Hi E.C.O. Landscaping team, "), vars).startsWith("Hi E.C.O. Landscaping team,\n\nHassan here"));
// The model's most common slip (474 drafts in one week): the greeting without its comma. Repaired, not thrown away.
for (const g of ["Hi Oak Tree Care team", "Hi Mike", "Hi there!"]) {
  const d = tidyDraft("form", fb.replace("Hi there,", g), vars);
  assert.ok(d.startsWith(`${g.replace(/!$/, "")},\n\n`), d.slice(0, 40));
  assert.equal(checkDraft("form", fs, d, vars), null);
}
// Shouting copied from their site is title-cased; short codes (LLC, TX) and HTTPS stay.
assert.ok(tidyDraft("form", fb.replace("built from", "built from your TREE SERVICE LLC work in TX and"), vars).includes("your Tree Service LLC work in TX"));
assert.ok(tidyDraft("form", fb.replace("built from", "built on HTTPS from"), vars).includes("on HTTPS from"));
// Structure that tidyDraft can't fix is rejected.
assert.equal(checkDraft("form", fs, fb.replace(/\n\n/g, " "), vars), "no paragraph breaks");
assert.equal(checkDraft("form", fs, fb.replace("Hi there,\n\n", "Hi there, "), vars), "greeting not on its own line");
assert.equal(checkDraft("form", fs, fb.replace("Thanks,\nHassan", "Thanks"), vars), "no sign-off");
// The model sometimes greets the sender instead of the prospect.
assert.equal(checkDraft("form", fs, fb.replace("Hi there,", "Hi Hassan from Kyne.dev,"), vars), "addresses the sender");
assert.equal(checkDraft("form", fs, fb.replace("new site?", "new site, Hassan?"), vars), "addresses the sender");
assert.equal(checkDraft("form", "Hi Hassan from Kyne.dev", fb, vars), "addresses the sender");
// Ratings and review counts must match the lead data ("4.9 stars" was copied from a prompt example).
const brief = { ...vars, brief: "Google rating: 5 from 3 reviews\nTheir description: Forty years of experience." };
assert.equal(checkDraft("form", fs, fb.replace("built from", "built from your 5.0 stars from 3 reviews and"), brief), null);
assert.equal(checkDraft("form", fs, fb.replace("built from", "built from your 4.9 stars and"), brief), "number not in lead data (4.9)");
assert.equal(checkDraft("form", fs, fb.replace("built from", "built from your 40 years and"), brief), "number not in lead data (40)");
// Replies with real line breaks inside the JSON strings still parse.
assert.deepEqual(extractJson('{"email": {"subject": "Hi", "body": "Hi team,\n\nSee \\"this\\"\r\nHassan"}}'), { email: { subject: "Hi", body: 'Hi team,\n\nSee "this"\nHassan' } });
console.log("ai-copy ok");
