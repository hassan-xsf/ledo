// API smoke check for the extension endpoints. Needs `npm run dev`, or LEDO_URL=https://ledo.kyne.dev: npx tsx scripts/ext-smoke.ts
import "dotenv/config";
const B = `${process.env.LEDO_URL ?? "http://localhost:3000"}/api/ext`;
const j = async (path: string, init: RequestInit = {}, token?: string) => {
  const r = await fetch(B + path, { ...init, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) } });
  return [r.status, await r.json()] as const;
};
const short = (o: any) => JSON.stringify(o).slice(0, 400);
console.log("bad login", short(await j("/login", { method: "POST", body: JSON.stringify({ user: "x", password: "y" }) })));
const [, login] = await j("/login", { method: "POST", body: JSON.stringify({ user: process.env.ADMIN_USER, password: process.env.ADMIN_PASSWORD }) });
const t = login.token;
console.log("login", login.ok, login.user, login.role);
console.log("no token", short(await j("/me")));
console.log("me", short(await j("/me", {}, t)));
for (const u of ["https://thewholebloominglandscape.com/about", "https://www.instagram.com/verdeqatar/", "https://www.landscapingpeople.com/", "https://www.instagram.com/p/abc123/", "https://www.facebook.com/profile.php?id=61555899704205", "https://www.google.com/search?q=x", "https://brand-new-landscaper-example.com"])
  console.log("lookup", u, short(await j(`/lookup?url=${encodeURIComponent(u)}`, {}, t)));
console.log("queue", short(await j("/queue?tab=ready", {}, t)));
console.log("mine", short(await j("/queue?tab=mine", {}, t)));
console.log("sent empty", short(await j("/leads/website/1/sent", { method: "POST", body: JSON.stringify({ text: "" }) }, t)));
console.log("bad kind", short(await j("/leads/foo/1", {}, t)));
console.log("bad niche", short(await j("/recreate", { method: "POST", body: JSON.stringify({ url: "https://x-example.com", kind: "website", niche: "clothing" }) }, t)));
console.log("bad slug", short(await j("/recreate", { method: "POST", body: JSON.stringify({ url: "https://x-example.com", kind: "website", slug: "A!" }) }, t)));
console.log("existing", short(await j("/recreate", { method: "POST", body: JSON.stringify({ url: "https://thewholebloominglandscape.com/", kind: "website" }) }, t)));
