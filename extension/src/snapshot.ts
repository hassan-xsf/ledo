import type { Snapshot } from "./types";

/**
 * Runs inside the page via chrome.scripting.executeScript, so it must stay self-contained:
 * no imports, no references to anything outside this function body. Never throws.
 */
export function extractSnapshot(): Snapshot {
  const out: Snapshot = {};
  const host = location.hostname.replace(/^www\./, "");
  const social = /(^|\.)instagram\.com$/.test(host) ? "ig" : /(^|\.)facebook\.com$/.test(host) ? "fb" : "";
  const meta = (sel: string) => (document.querySelector(sel) as HTMLMetaElement | null)?.content?.trim() || undefined;
  const abs = (u?: string | null) => {
    if (!u) return undefined;
    try {
      const url = new URL(u, location.href);
      return url.protocol === "https:" ? url.href : undefined;
    } catch {
      return undefined;
    }
  };
  const uniq = (xs: (string | undefined)[], max: number) => [...new Set(xs.filter(Boolean) as string[])].slice(0, max);
  const safe = (fn: () => void) => {
    try {
      fn();
    } catch {
      /* partial data is fine */
    }
  };

  safe(() => {
    out.title = document.title?.trim().slice(0, 300) || undefined;
    out.description = (meta('meta[name="description"]') || meta('meta[property="og:description"]'))?.slice(0, 1000);
    out.siteName = meta('meta[property="og:site_name"]');
    out.ogImage = abs(meta('meta[property="og:image"]'));
  });

  safe(() => {
    const icon = document.querySelector('link[rel~="icon"], link[rel="apple-touch-icon"]') as HTMLLinkElement | null;
    out.favicon = abs(icon?.getAttribute("href")) ?? abs("/favicon.ico");
  });

  safe(() => {
    const isLogo = (img: HTMLImageElement) =>
      /logo/i.test([img.currentSrc || img.src, img.alt, img.className.toString(), img.id].join(" "));
    const imgs = [
      ...document.querySelectorAll<HTMLImageElement>("header img, nav img"),
      ...document.querySelectorAll<HTMLImageElement>("img"),
    ];
    const logo = imgs.find(isLogo);
    out.logo = abs(logo?.currentSrc || logo?.src);
  });

  safe(() => {
    const found = new Map<string, number>(); // url -> rendered area
    const add = (u: string | undefined, area: number) => {
      if (u && !u.startsWith("data:") && area > (found.get(u) ?? 0)) found.set(u, area);
    };
    const root = social === "ig" ? document.querySelector("main") ?? document : social === "fb" ? document.querySelector('[role="main"]') ?? document : document;
    root.querySelectorAll<HTMLImageElement>("img").forEach((img) => {
      const r = img.getBoundingClientRect();
      const big = img.naturalWidth >= 300 && img.naturalHeight >= 200;
      // Profile grids render thumbnails small, so on IG/FB accept anything reasonably sized.
      const gridOk = social && r.width >= 100 && r.height >= 100;
      if ((big || gridOk) && r.width > 0 && r.height > 0) add(abs(img.currentSrc || img.src), r.width * r.height);
    });
    if (!social) {
      let checked = 0;
      for (const el of document.querySelectorAll<HTMLElement>("section, div, header, figure, a, li")) {
        if (++checked > 3000) break;
        const r = el.getBoundingClientRect();
        if (r.width < 300 || r.height < 200) continue;
        const bg = getComputedStyle(el).backgroundImage;
        if (!bg || bg === "none") continue;
        for (const m of bg.matchAll(/url\(["']?([^"')]+)["']?\)/g)) add(abs(m[1]), r.width * r.height);
      }
    }
    out.images = [...found.entries()].sort((a, b) => b[1] - a[1]).slice(0, 20).map(([u]) => u);
  });

  safe(() => {
    const counts = new Map<string, number>();
    const toHex = (c: string | undefined, weight: number) => {
      if (!c) return;
      let r: number, g: number, b: number, a = 1;
      const hex = c.trim().match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
      if (hex) {
        const h = hex[1].length === 3 ? [...hex[1]].map((x) => x + x).join("") : hex[1];
        [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
      } else {
        const m = c.match(/rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:[\s,/]+([\d.]+%?))?/);
        if (!m) return;
        [r, g, b] = [m[1], m[2], m[3]].map(Number);
        if (m[4]) a = m[4].endsWith("%") ? parseFloat(m[4]) / 100 : Number(m[4]);
      }
      if (a < 0.5) return;
      const max = Math.max(r, g, b), min = Math.min(r, g, b);
      const light = (max + min) / 2 / 255;
      const sat = max === min ? 0 : (max - min) / (255 - Math.abs(max + min - 255));
      if (light > 0.94 || light < 0.08 || sat < 0.18) return; // near-white, near-black, grey
      const key = "#" + [r, g, b].map((x) => Math.round(x).toString(16).padStart(2, "0")).join("");
      counts.set(key, (counts.get(key) ?? 0) + weight);
    };
    toHex(meta('meta[name="theme-color"]'), 100);
    const sample = (sel: string, prop: "backgroundColor" | "color", weight: number, max = 40) => {
      let n = 0;
      for (const el of document.querySelectorAll<HTMLElement>(sel)) {
        if (n++ >= max) break;
        toHex(getComputedStyle(el)[prop], weight);
      }
    };
    sample("header, nav, [class*='header'], [class*='navbar']", "backgroundColor", 5, 10);
    sample("button, .btn, [class*='button'], a[class*='btn'], input[type='submit']", "backgroundColor", 3);
    sample("a", "color", 1, 80);
    sample("h1, h2", "color", 2, 10);
    out.colors = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([c]) => c);
  });

  let text = "";
  safe(() => {
    text = (document.body?.innerText ?? "").replace(/\s+/g, " ").trim();
    out.text = text.slice(0, 5000);
  });

  safe(() => {
    const anchors = [...document.querySelectorAll<HTMLAnchorElement>("a[href]")];
    const hrefs = anchors.map((a) => a.href);
    const emails: string[] = [...(text.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi) ?? [])];
    hrefs.filter((h) => h.startsWith("mailto:")).forEach((h) => emails.push(decodeURIComponent(h.slice(7).split("?")[0])));
    out.emails = uniq(emails.map((e) => e.toLowerCase()).filter((e) => !/\.(png|jpe?g|gif|webp|svg)$/.test(e)), 10);
    // Text matches: drop decimals/stats ("1.74", "2025 99.999"); dots only in the 555.123.4567 shape.
    const phones: string[] = [...(text.match(/\+?\d[\d\s().-]{7,}\d/g) ?? [])].filter(
      (p) => !p.includes(".") || /^\(?\d{3}\)?\.\d{3}\.\d{4}$/.test(p),
    );
    hrefs.filter((h) => h.startsWith("tel:")).forEach((h) => phones.unshift(decodeURIComponent(h.slice(4))));
    out.phones = uniq(phones.map((p) => p.trim()).filter((p) => p.replace(/\D/g, "").length >= 8 && p.replace(/\D/g, "").length <= 15), 10);
    out.socials = uniq(
      hrefs.filter((h) => /^https?:\/\/([a-z0-9-]+\.)*(instagram\.com|facebook\.com|fb\.com|wa\.me|api\.whatsapp\.com|tiktok\.com)\//i.test(h)),
      20,
    );
  });

  if (social) {
    safe(() => {
      const og = meta('meta[property="og:description"]') ?? "";
      const ogTitle = meta('meta[property="og:title"]') ?? "";
      const header = (document.querySelector("header") as HTMLElement | null)?.innerText ?? "";
      const parseCount = (s: string) => {
        const m = s.match(/([\d.,]+)\s*([KMB])?\s*(followers|follower|people follow|likes)/i);
        if (!m) return undefined;
        const mult = { K: 1e3, M: 1e6, B: 1e9 }[(m[2] ?? "").toUpperCase() as "K" | "M" | "B"] ?? 1;
        const num = mult === 1 ? Number(m[1].replace(/[.,]/g, "")) : Number(m[1].replace(",", "."));
        return Number.isFinite(num) ? Math.round(num * mult) : undefined;
      };
      const name =
        (social === "ig" ? og.match(/from (.+?) \(@/)?.[1] : undefined) ||
        ogTitle.replace(/\s*[(•|].*$/, "").trim() ||
        (document.querySelector("h1, h2") as HTMLElement | null)?.innerText?.trim();
      // IG header text: name, then bio lines after the stats row.
      let bio: string | undefined;
      if (social === "ig" && header) {
        const lines = header.split("\n").map((l) => l.trim()).filter(Boolean);
        const stats = lines.findIndex((l) => /followers/i.test(l));
        bio = lines.slice(stats + 1).filter((l) => !/^(following|posts?|\d)/i.test(l)).join("\n").slice(0, 600) || undefined;
      }
      const headerImg = document.querySelector("header img") as HTMLImageElement | null;
      out.profile = {
        name: name?.slice(0, 200) || undefined,
        bio: bio ?? (og.includes(" - ") ? undefined : og.slice(0, 600) || undefined),
        followers: parseCount(header) ?? parseCount(og) ?? parseCount(text.slice(0, 4000)),
        avatar: abs(meta('meta[property="og:image"]')) ?? abs(headerImg?.currentSrc || headerImg?.src),
      };
    });
  }

  // Keep the payload small (~200KB cap).
  safe(() => {
    while (JSON.stringify(out).length > 200_000) {
      if (out.text && out.text.length > 1000) out.text = out.text.slice(0, out.text.length / 2);
      else if (out.images && out.images.length > 3) out.images = out.images.slice(0, out.images.length / 2);
      else break;
    }
  });
  return out;
}
