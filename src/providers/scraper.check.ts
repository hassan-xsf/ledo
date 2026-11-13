import "@/lib/load-env";
import assert from "node:assert/strict";
import { profileFromScraper } from "./scraper";

/** Self-check for the scraper-service mapper:  npx tsx src/providers/scraper.check.ts */

// Trimmed real /instagram/profiles output (landartdublin, Nov 2026).
const ig = profileFromScraper({
  platform: "instagram",
  handle: "LandArtDublin",
  displayName: "LandArt - Garden Design, Landscaping & Planting",
  bio: "Exceptional gardens, beautifully built",
  followers: 11385,
  following: 1029,
  postsCount: null,
  isPrivate: false,
  profilePicUrl: "https://scontent.cdninstagram.com/x.jpg",
  externalUrls: ["http://www.landart.ie/", null],
  linkedPage: null,
  posts: [
    {
      url: "https://www.instagram.com/p/DffpJxhDbEL/",
      caption: "A family garden in Blackrock",
      imageUrl: "https://instagram.fruh6-2.fna.fbcdn.net/y.webp",
      timestamp: "2026-11-08T20:43:58Z",
      likesCount: 38,
      commentsCount: 2,
      comments: [],
      tagged: ["mekertuinen"],
    },
  ],
  related: [],
});
assert.ok(ig);
assert.equal(ig.handle, "landartdublin");
assert.equal(ig.followers, 11385);
assert.equal(ig.isPrivate, false);
assert.deepEqual(ig.externalUrls, ["http://www.landart.ie/"]);
assert.equal(ig.posts.length, 1);
assert.equal(ig.posts[0].timestamp, "2026-11-08T20:43:58.000Z");
assert.equal(ig.posts[0].likesCount, 38);
assert.deepEqual(ig.posts[0].tagged, ["mekertuinen"]);

const fb = profileFromScraper({
  platform: "facebook",
  handle: "perrysburglandscape",
  displayName: "Perrysburg Landscape LLC",
  category: "Landscape Company",
  followers: 1049,
  externalUrls: ["http://www.PerrysburgLandscape.com/"],
  businessPhone: "(419) 870-1771",
  businessEmail: "perrysburglandscape@gmail.com",
  runningAds: false,
});
assert.ok(fb);
assert.equal(fb.businessPhone, "(419) 870-1771");
assert.equal(fb.runningAds, undefined);
assert.deepEqual(fb.posts, []);

assert.equal(profileFromScraper({ handle: "x" }), null); // no platform
assert.equal(profileFromScraper(null), null);

console.log("scraper.check ok");
