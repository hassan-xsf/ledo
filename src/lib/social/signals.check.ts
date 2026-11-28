import "@/lib/load-env";
import assert from "node:assert/strict";
import { DEFAULT_SETTINGS } from "@/lib/settings";
import { classifyLinks, countryReject, extractWhatsapp, indianReason, normalizePhone, painScore, painSignals, chooseChannel, linkTypeOf } from "./signals";
import { normalizeHandle } from "./leads";
import { parseSearchResult, postOwner } from "./discover";
import { deepLink } from "./links";
import { plainText } from "./draft";

/** Self-check for the pure social logic:  npx tsx src/lib/social/signals.check.ts */

assert.equal(linkTypeOf("https://wa.me/923001234567"), "whatsapp");
assert.equal(linkTypeOf("https://linktr.ee/noor"), "link_in_bio");
assert.equal(linkTypeOf("https://forms.gle/abc"), "form");
assert.equal(linkTypeOf("https://www.daraz.pk/shop/x"), "marketplace");
assert.equal(linkTypeOf("https://noorthreads.myshopify.com"), "website");
assert.equal(linkTypeOf("https://noor.wixsite.com/shop"), "link_in_bio");
assert.equal(classifyLinks(["https://wa.me/1", "https://noorthreads.com"]), "website");
assert.equal(classifyLinks([]), "none");

assert.equal(normalizePhone("0300-1234567", "92"), "923001234567");
assert.equal(normalizePhone("+971 50 123 4567", "92"), "971501234567");
assert.equal(normalizePhone("12345", "92"), null);
assert.equal(extractWhatsapp("Order on WhatsApp 📲 0300 1234567", [], "92"), "923001234567");
assert.equal(extractWhatsapp("Lahore based. Call 0300 1234567", [], "92"), null);
assert.equal(extractWhatsapp("", ["https://api.whatsapp.com/send?phone=923331112222"], "92"), "923331112222");

const posts = [
  { timestamp: "2026-10-20T00:00:00Z", comments: ["Price?", "so pretty", "how to order", "available in M?", "pp plz"], tagged: [] },
  { timestamp: "2026-10-28T00:00:00Z", comments: ["DM", "kitne ka hai"], tagged: [] },
];
const pain = painSignals(posts, DEFAULT_SETTINGS.social);
assert.equal(pain.checked, 7);
assert.equal(pain.price, 3); // Price?, pp plz, kitne
assert.equal(pain.order, 2); // how to order, DM
assert.equal(pain.available, 1);
assert.equal(painScore(pain), 6);
assert.equal(painScore(painSignals([], DEFAULT_SETTINGS.social)), null);
// "dm" must not match inside words
assert.equal(painSignals([{ comments: ["admire this"], tagged: [] }], DEFAULT_SETTINGS.social).order, 0);

assert.equal(chooseChannel({ platform: "instagram", whatsapp: "92300" }), "whatsapp");
assert.equal(chooseChannel({ platform: "facebook" }), "messenger");
assert.equal(chooseChannel({ platform: "instagram" }), "instagram");

assert.equal(normalizeHandle("instagram", "https://www.instagram.com/Noor.Threads/?hl=en"), "noor.threads");
assert.equal(normalizeHandle("instagram", "@crumbandcrust.bakes"), "crumbandcrust.bakes");
assert.equal(normalizeHandle("instagram", "bad handle!"), null);
assert.equal(normalizeHandle("facebook", "https://facebook.com/profile.php?id=100012345"), "100012345");

const ig = parseSearchResult(
  { url: "https://www.instagram.com/noor.threads/", title: "Noor Threads (@noor.threads) • Instagram photos and videos", snippet: "14.2K Followers, 310 Following, 512 Posts - Order on WhatsApp" },
  "instagram",
);
assert.deepEqual(ig && { handle: ig.handle, followers: ig.followers }, { handle: "noor.threads", followers: 14200 });
const post = parseSearchResult({ url: "https://www.instagram.com/p/Cxyz/", title: "Crumb & Crust (@crumbandcrust.bakes) on Instagram", snippet: "" }, "instagram");
assert.equal(post?.handle, "crumbandcrust.bakes");
assert.equal(parseSearchResult({ url: "https://www.instagram.com/explore/tags/x/", title: "#x", snippet: "" }, "instagram"), null);
// Real Serper post/reel results
assert.equal(postOwner("DM to order or order through WhatsApp. . . . #viral ...", '... likes, 11 comments - tajwar.official on May 17, 2026: "DM to order ... Lahor'), "tajwar.official");
assert.equal(postOwner("DM TO ORDER 📢NOURA", '22K likes, 388 comments - nighatahmadofficial on January 28, 2026: "DM TO ORDER'), "nighatahmadofficial");
assert.equal(postOwner("SL! | Women's Clothing | DM SIZE to ORDER yours! ...", "mirare_official_. •. Follow · Lahore Pakistan"), "mirare_official_");
assert.equal(postOwner("Feminine urge to wear these dresses", "Lahore, Pakistan. 21 likes. khadijairshadclothing ... fashion"), "khadijairshadclothing");
assert.equal(postOwner("Rimal✨ Eid edit vol.4 — order now Dm to place your ...", "@iram.pk make your day special"), "iram.pk");
assert.equal(postOwner("A little retail therapy never hurt anybody… probably.", "... DM to order . . . By Nabeera, Pakistani"), null);
assert.equal(parseSearchResult({ url: "https://www.facebook.com/noorthreads/", title: "Noor", snippet: "1,234 likes" }, "facebook")?.handle, "noorthreads");

const lead = { platform: "instagram" as const, handle: "noor.threads", whatsapp: "923001234567", facebookPage: null, businessEmail: null };
assert.equal(deepLink("whatsapp", lead, "Hi there"), "https://wa.me/923001234567?text=Hi%20there");
assert.equal(deepLink("instagram", lead, "x"), "https://ig.me/m/noor.threads");
assert.equal(deepLink("messenger", lead, "x"), null);

assert.equal(
  plainText("**Assalamu alaikum!**\nStore: [zz-demo.kyne.dev](zz-demo.kyne.dev). Hassan"),
  "Assalamu alaikum!\nStore: zz-demo.kyne.dev. Hassan",
);


// Leads with their own site get a redesign pitch; a draft claiming they have none is rejected.
{
  const { checkSocialDraft, ownWebsite } = await import("./draft");
  assert.equal(ownWebsite({ externalUrls: ["https://wa.me/971500000000", "https://www.verde-qatar.com/"] }), "https://www.verde-qatar.com/");
  assert.equal(ownWebsite({ externalUrls: ["https://linktr.ee/x"] }), null);
  const url = "x-demo.kyne.dev";
  assert.equal(checkSocialDraft(`Noticed you don't have a website yet, so I built one: ${url}`, url, true), "says they have no website, but they do");
  assert.equal(checkSocialDraft(`I made a fresh version of your website: ${url}`, url, true), null);
  assert.equal(checkSocialDraft(`Noticed you don't have a website yet: ${url}`, url, false), null);
}

{
  // Dashes never survive: em/en dash and spaced hyphen become commas; hyphens in words and links stay.
  assert.equal(plainText("Saw your project with Sarico — great work"), "Saw your project with Sarico, great work");
  assert.equal(plainText("Hey! – take a look - it is live"), "Hey! take a look, it is live");
  assert.equal(plainText("See https://tri-county-demo.kyne.dev now"), "See https://tri-county-demo.kyne.dev now");
}

{
  const { composeComment, composeDraft, hookOf, checkSocialDraft } = await import("./draft");
  // Facebook comment: no greeting, no sign-off, link inline, ends on a question, short enough to pass the comment cap.
  const fb = composeComment(hookOf("great work on the Memphis sprinkler install.", ".")!, { demoUrl: "https://x-demo.kyne.dev" });
  assert.equal(fb, "Great work on the Memphis sprinkler install. I made you a free demo website from your posts: https://x-demo.kyne.dev Want me to send over the details?");
  assert.equal(checkSocialDraft(fb, "https://x-demo.kyne.dev", false, 280), null);
  assert.equal(hookOf("Hey! Saw your project with Sarico — great work. I built a fresh version of your site at https://x-demo.kyne.dev."), "Saw your project with Sarico, great work. I built a fresh version of your site at:");
  assert.equal(hookOf("Hi"), null);
  const msg = composeDraft("Loved the patio project:", { demoUrl: "https://x-demo.kyne.dev" }, { sender: { name: "Hassan", company: "Kyne.dev", email: "", whatsapp: "", website: "", phone: "" } });
  assert.match(msg, /^Hey!\n\nLoved the patio project:\nhttps:\/\/x-demo\.kyne\.dev\n\nIt's already live.*your website\?\n\nHassan, Kyne\.dev$/s);
}

assert.equal(indianReason({ whatsapp: "918140123456" }), "Indian phone number (+91)");
assert.equal(indianReason({ bio: "AC repair, starting ₹499" }), "prices in rupees (₹)");
assert.equal(indianReason({ bio: "Electrician in Varanasi" }), "bio says India");
assert.equal(indianReason({ businessPhone: "+1 917-555-0100", bio: "HVAC in Indianapolis, Indiana" }), null);
// Target countries: before the AI only hard evidence rejects; after it the AI's country decides.
assert.equal(countryReject({ businessPhone: "+211 929 000 000" }), "phone number outside US/CA/UK/AU/UAE");
assert.equal(countryReject({ businessPhone: "+44 7904 123456" }), null);
assert.equal(countryReject({ whatsapp: "6025550100" }), null); // bare local number: no verdict yet
assert.equal(countryReject({}), null);
assert.equal(countryReject({}, "BR"), "country BR, not US/CA/UK/AU/UAE");
assert.equal(countryReject({}, "uk"), null);
assert.equal(countryReject({}, "AE"), null);
assert.equal(countryReject({}, ""), "country unknown");
assert.equal(countryReject({ businessPhone: "+1 602-555-0100" }, ""), null);
assert.equal(countryReject({ whatsapp: "971501234567" }, ""), null);

console.log("social signals: all checks passed");
process.exit(0);
