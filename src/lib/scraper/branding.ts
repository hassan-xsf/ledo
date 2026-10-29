import type { CheerioAPI } from "cheerio";
import type { AnyNode, Element } from "domhandler";
import type { Branding } from "@/lib/types";
import { absoluteUrl, ancestors, cleanText, findJsonLdValues, isSameSite, jsonLdObjects, visibleText } from "./html";

/** Stylesheets that only carry framework/plugin defaults. */
const GENERIC_CSS = /bootstrap|font-?awesome|fontawesome|jquery|slick|swiper|owl\.|animate|woocommerce|wp-block-library|dashicons|elementor\/assets|frontend(\.min)?\.css|icons?\.css|lightbox|fancybox|magnific|normalize|reset/i;
const PREFERRED_CSS = /style|theme|custom|global|main|site|post-\d+|app/i;

/** Palette colours every WordPress / Elementor install ships with. */
const DEFAULT_PALETTE = new Set([
  "#cf2e2e", "#ff6900", "#fcb900", "#7bdcb5", "#00d084", "#8ed1fc", "#0693e3", "#9b51e0",
  "#abb8c3", "#f78da7", "#6ec1e4", "#54595f", "#7a7a7a", "#61ce70", "#0073aa", "#00a0d2",
  "#2271b1", "#135e96", "#d63638", "#4f94d4",
  // Theme / form-plugin defaults (Astra, Divi, Gravity Forms).
  "#0170b9", "#2ea3f2", "#c02b0a", "#204ce5",
  // Social network brand colours from share/follow buttons.
  "#3b5998", "#1877f2", "#4267b2", "#0077b5", "#0a66c2", "#bd081c", "#e60023", "#cb2027", "#1da1f2",
  "#55acee", "#00aced", "#ff0000", "#cd201f", "#c4302b", "#e4405f", "#833ab4", "#25d366", "#dd4b39",
  "#db4437", "#ea4335", "#fe2c55",
]);

const GENERIC_FONTS = new Set([
  "sans-serif", "serif", "monospace", "cursive", "fantasy", "system-ui", "ui-sans-serif", "ui-serif",
  "ui-monospace", "-apple-system", "blinkmacsystemfont", "inherit", "initial", "unset", "revert", "emoji",
]);
const ICON_FONT_RE = /awesome|icon|glyph|dashicons|eicons|elementor|ionicons|themify|etmodules|swiper|slick|revicons|fontello|socicon|star|wpforms|fallback/i;

const SOCIAL_HOSTS: [string, RegExp][] = [
  ["facebook", /(^|\.)facebook\.com$|(^|\.)fb\.com$/],
  ["instagram", /(^|\.)instagram\.com$/],
  ["linkedin", /(^|\.)linkedin\.com$/],
  ["x", /(^|\.)(twitter|x)\.com$/],
  ["youtube", /(^|\.)youtube\.com$|^youtu\.be$/],
  ["tiktok", /(^|\.)tiktok\.com$/],
];

const SERVICE_RE =
  /servic|install|repair|mainten|design|clean|removal|care\b|mow|lawn|landscap|hardscap|irrigat|sprinkler|patio|paver|paving|fenc|deck|tree|garden|plant|mulch|sod\b|turf|drain|lighting|snow|roof|plumb|electric|paint|remodel|renovat|construct|pressure|wash|gutter|pest|hvac|heating|cooling|concrete|masonry|retaining|wall|pool|trimm|prun|grading|excavat|weed|fertili|aerat|seed|hedge|stone|outdoor|kitchen|bath|flooring|window|door|cabinet|tile|insulation|solar|junk|haul|moving|detail|repair/i;
const NOT_SERVICE_RE =
  /^(home|about|about us|contact|contact us|blog|news|gallery|portfolio|testimonials|reviews|faq|faqs|careers|jobs|privacy|terms|login|cart|shop|menu|search|read more|learn more|view more|see more|call|call now|get a quote|free quote|free estimate|request a quote|get started|our services|services|all services|view all services|what we do|our work|projects)$/i;

interface WeightedCounter {
  add(key: string, weight?: number): void;
  top(n: number): string[];
}

function counter(): WeightedCounter {
  const counts = new Map<string, number>();
  return {
    add(key, weight = 1) {
      counts.set(key, (counts.get(key) ?? 0) + weight);
    },
    top(n) {
      return [...counts].sort((a, b) => b[1] - a[1]).slice(0, n).map(([k]) => k);
    },
  };
}

function meta($: CheerioAPI, ...keys: string[]): string | undefined {
  for (const key of keys) {
    const value = $(`meta[property="${key}"], meta[name="${key}"]`).attr("content");
    if (value?.trim()) return cleanText(value);
  }
  return undefined;
}

// ---------------------------------------------------------------- colours

/** "#abc" / "rgb(1,2,3)" -> "#aabbcc"; null for transparent or unparsable values. */
function toHex(value: string): string | null {
  const v = value.trim().toLowerCase();
  const hex = v.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/);
  if (hex) {
    const h = hex[1].length === 3 ? [...hex[1]].map((c) => c + c).join("") : hex[1];
    return `#${h}`;
  }
  const rgb = v.match(/^rgba?\(\s*(\d{1,3})[\s,]+(\d{1,3})[\s,]+(\d{1,3})(?:[\s,/]+([\d.]+%?))?\s*\)$/);
  if (!rgb) return null;
  if (rgb[4] !== undefined && parseFloat(rgb[4]) < (rgb[4].endsWith("%") ? 50 : 0.5)) return null;
  const parts = rgb.slice(1, 4).map((n) => Math.min(255, Number(n)));
  return `#${parts.map((n) => n.toString(16).padStart(2, "0")).join("")}`;
}

/** Drop near-white, near-black and grey colours: they say nothing about the brand. */
function isBrandish(hex: string): boolean {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const s = max === min ? 0 : (max - min) / (1 - Math.abs(2 * l - 1));
  return s >= 0.2 && l >= 0.1 && l <= 0.92;
}

const COLOR_VALUE_RE = /#(?:[0-9a-f]{6}|[0-9a-f]{3})(?![0-9a-z])|rgba?\([^)]*\)/gi;

/** Count colours in CSS declaration text. Brand-named custom properties weigh more. */
function countColors(css: string, colors: WeightedCounter, baseWeight: number) {
  // Only look inside declaration blocks so "#fade" id selectors aren't read as colours.
  const blocks = css.includes("{") ? (css.match(/\{[^{}]*\}/g) ?? []) : [css];
  for (const block of blocks) {
    for (const decl of block.replace(/[{}]/g, "").split(";")) {
      const colon = decl.indexOf(":");
      if (colon < 0) continue;
      const prop = decl.slice(0, colon).trim().toLowerCase();
      if (prop.startsWith("--wp--preset") || prop.startsWith("--wp-admin")) continue;
      const weight = /primary|accent|brand|main|theme|secondary/.test(prop) ? baseWeight * 3 : baseWeight;
      for (const raw of decl.slice(colon + 1).match(COLOR_VALUE_RE) ?? []) {
        const hex = toHex(raw);
        if (hex && isBrandish(hex) && !DEFAULT_PALETTE.has(hex)) colors.add(hex, weight);
      }
    }
  }
}

// ---------------------------------------------------------------- fonts

function googleFontFamilies(href: string): string[] {
  try {
    const u = new URL(href);
    return u.searchParams
      .getAll("family")
      .flatMap((f) => f.split("|"))
      .map((f) => cleanText(f.split(":")[0].replace(/\+/g, " ")))
      .filter(Boolean);
  } catch {
    return [];
  }
}

function countFonts(css: string, fonts: WeightedCounter) {
  for (const m of css.matchAll(/(?<![\w-])font-family\s*:\s*([^;{}]+)/gi)) {
    const first = m[1].split(",")[0].replace(/!important/i, "").replace(/["']/g, "").trim();
    if (!first || first.startsWith("var(") || GENERIC_FONTS.has(first.toLowerCase()) || ICON_FONT_RE.test(first)) continue;
    fonts.add(first);
  }
}

// ---------------------------------------------------------------- images

/** Best URL of an <img>, preferring lazy-load attributes and the largest srcset entry. */
function imageSrc($: CheerioAPI, el: Element, base: string): string | null {
  const $el = $(el);
  const srcset = ["data-srcset", "data-lazy-srcset", "nitro-lazy-srcset", "srcset"].map((a) => $el.attr(a)).find(Boolean);
  if (srcset) {
    const largest = srcset
      .split(",")
      .map((s) => s.trim().split(/\s+/))
      .map(([url, size]) => ({ url, size: parseFloat(size ?? "0") || 0 }))
      .sort((a, b) => b.size - a.size)[0];
    const abs = absoluteUrl(largest?.url, base);
    if (abs) return abs;
  }
  for (const attr of ["data-src", "data-lazy-src", "nitro-lazy-src", "data-original", "data-lazy", "src"]) {
    const abs = absoluteUrl($el.attr(attr), base);
    if (abs) return abs;
  }
  return null;
}

function hasHint($: CheerioAPI, el: Element, re: RegExp, levels: number): boolean {
  return [el, ...ancestors(el, levels)].some((node) => {
    const $n = $(node);
    return re.test(`${$n.attr("class") ?? ""} ${$n.attr("id") ?? ""}`) || (node === el && re.test(`${$n.attr("src") ?? ""} ${$n.attr("alt") ?? ""}`));
  });
}

const HEADER_SEL = 'header, nav, [class*="header" i], [id*="header" i], [class*="navbar" i]';
const FOOTER_SEL = 'footer, nav, [class*="footer" i]';

/** True if `el` sits inside a `selector` region. Ignores <body>/<html>, whose classes
 * (e.g. Elementor's "ehf-footer") say nothing about where the element is. */
function inRegion($: CheerioAPI, el: AnyNode, selector: string): boolean {
  return $(el).is(selector) || $(el).parentsUntil("body").filter(selector).length > 0;
}

function findLogo($: CheerioAPI, base: string): string | undefined {
  const imgs = $("img").toArray();
  const inHeader = (el: Element) => inRegion($, el, HEADER_SEL);
  const isLogo = (el: Element) => hasHint($, el, /logo|brand/i, 3);

  const pick =
    imgs.find((el) => inHeader(el) && isLogo(el)) ??
    imgs.find(isLogo) ??
    null;
  const fromImg = pick ? imageSrc($, pick, base) : null;
  if (fromImg) return fromImg;

  for (const obj of jsonLdObjects($)) {
    const logo = absoluteUrl(findJsonLdValues(obj, "logo")[0], base);
    if (logo) return logo;
  }
  const firstHeaderImg = imgs.find(inHeader);
  const headerSrc = firstHeaderImg ? imageSrc($, firstHeaderImg, base) : null;
  return headerSrc ?? absoluteUrl(meta($, "og:image"), base) ?? undefined;
}

function findFavicon($: CheerioAPI, base: string): string | undefined {
  const links = $('link[rel~="icon" i], link[rel="shortcut icon" i], link[rel="apple-touch-icon" i]').toArray();
  const href = links.map((l) => absoluteUrl($(l).attr("href"), base)).find(Boolean);
  return href ?? absoluteUrl("/favicon.ico", base) ?? undefined;
}

const JUNK_IMAGE_RE = /logo|icon|sprite|avatar|badge|pixel|spinner|loader|placeholder|flag|emoji|payment|star|rating|arrow|\.svg|\.gif|gravatar|facebook\.com\/tr/i;

function findImages($: CheerioAPI, base: string, logoUrl: string | undefined): string[] {
  const scored: { url: string; score: number }[] = [];
  const add = (url: string | null, score: number) => {
    if (url && url !== logoUrl && !JUNK_IMAGE_RE.test(url) && !scored.some((s) => s.url === url)) scored.push({ url, score });
  };

  $("img").each((_, el) => {
    const $el = $(el);
    if (inRegion($, el, FOOTER_SEL) || hasHint($, el, /logo|icon/i, 2)) return;
    const w = parseInt($el.attr("width") ?? "", 10);
    const h = parseInt($el.attr("height") ?? "", 10);
    if ((w && w < 250) || (h && h < 150)) return;
    add(imageSrc($, el, base), w && h ? w * h : 100_000);
  });
  $('[style*="background" i]').each((_, el) => {
    const url = ($(el).attr("style") ?? "").match(/url\(\s*['"]?([^'")]+)['"]?\s*\)/i)?.[1];
    add(absoluteUrl(url, base), 400_000);
  });
  add(absoluteUrl(meta($, "og:image"), base), 1_000_000);

  return scored.sort((a, b) => b.score - a.score).slice(0, 8).map((s) => s.url);
}

// ---------------------------------------------------------------- text

function findTagline($: CheerioAPI, title: string | undefined): string | undefined {
  const selectors = [".site-description", '[class*="tagline" i]', '[class*="slogan" i]', "h1", "h2", '[class*="hero" i] p'];
  const titleKey = title?.toLowerCase();
  for (const sel of selectors) {
    for (const el of $(sel).toArray()) {
      if (inRegion($, el, "nav, footer")) continue;
      const text = visibleText($, el);
      if (text.length >= 3 && text.length <= 140 && text.toLowerCase() !== titleKey) return text;
    }
  }
  return undefined;
}

function serviceText(raw: string): string | null {
  const text = cleanText(raw).replace(/[»›>|•]+$/g, "").trim();
  const words = text.split(" ").length;
  if (text.length < 3 || text.length > 50 || words > 6 || NOT_SERVICE_RE.test(text) || /[.!?]$|\d{3}|@/.test(text)) return null;
  return text;
}

/** Services from the "Services" nav submenu, then service-sounding headings and list items. */
function findServices($: CheerioAPI): string[] {
  const out = new Map<string, string>();
  const add = (raw: string) => {
    const text = serviceText(raw);
    if (text && out.size < 12 && !out.has(text.toLowerCase())) out.set(text.toLowerCase(), text);
  };

  $("li").each((_, li) => {
    const link = $(li).children("a").first();
    if (!/services|what we do|solutions/i.test(cleanText(link.text()))) return;
    $(li).find("ul li > a").each((_, a) => add(visibleText($, a)));
  });

  $("h2, h3, h4, li").each((_, el) => {
    if (inRegion($, el, "footer, form") || $(el).find("li").length) return;
    const text = visibleText($, el);
    if (SERVICE_RE.test(text)) add(text);
  });
  return [...out.values()];
}

function findSocials($: CheerioAPI, base: string): Record<string, string> {
  const socials: Record<string, string> = {};
  $("a[href]").each((_, el) => {
    const url = absoluteUrl($(el).attr("href"), base);
    if (!url || /sharer|share\?|intent\/tweet|\/share\b|shareArticle/i.test(url)) return;
    const host = new URL(url).hostname.toLowerCase().replace(/^www\./, "");
    for (const [network, re] of SOCIAL_HOSTS) {
      if (!socials[network] && re.test(host) && new URL(url).pathname.length > 1) socials[network] = url;
    }
  });
  return socials;
}

function textSample($: CheerioAPI, maxLength = 600): string | undefined {
  const skip = (el: Element) =>
    ["nav", "footer", "form", "button", "select"].includes(el.name) || $(el).attr("role") === "navigation";
  // <main> when it holds real copy (not e.g. a modal); otherwise the body minus its header bar.
  const main = $("main").toArray().find((el) => visibleText($, el, skip).length > 200);
  const body = $("body").get(0);
  if (!main && !body) return undefined;
  const text = main ? visibleText($, main, skip) : visibleText($, body!, (el) => skip(el) || el.name === "header");
  if (!text) return undefined;
  if (text.length <= maxLength) return text;
  const cut = text.slice(0, maxLength);
  return `${cut.slice(0, cut.lastIndexOf(" ") > 0 ? cut.lastIndexOf(" ") : maxLength)}…`;
}

// ---------------------------------------------------------------- public

/** Same-site stylesheets worth fetching for colours/fonts, most likely theme files first. */
export function brandStylesheets($: CheerioAPI, base: string, domain: string, max = 2): string[] {
  return $('link[rel~="stylesheet" i][href]')
    .toArray()
    .map((el) => absoluteUrl($(el).attr("href"), base))
    .filter((url): url is string => !!url && isSameSite(url, domain) && !GENERIC_CSS.test(url))
    .sort((a, b) => Number(PREFERRED_CSS.test(b)) - Number(PREFERRED_CSS.test(a)))
    .slice(0, max);
}

/** First tel: link, as shown on the page when it looks like a number. */
export function extractPhone($: CheerioAPI): string | null {
  for (const el of $('a[href^="tel:" i]').toArray()) {
    let href = ($(el).attr("href") ?? "").slice(4);
    try {
      href = decodeURIComponent(href);
    } catch {
      // keep raw
    }
    const digits = href.replace(/[^\d]/g, "");
    if (digits.length < 7 || digits.length > 15) continue;
    const text = cleanText($(el).text());
    if (text.replace(/[^\d]/g, "").endsWith(digits.slice(-7)) && text.length <= 25) return text;
    return href.trim();
  }
  return null;
}

/**
 * Brand details from the homepage. `stylesheets` is the text of any linked
 * CSS files fetched by the caller (used for colours and fonts).
 */
export function extractBranding($: CheerioAPI, pageUrl: string, stylesheets: string[] = []): Branding {
  const title = meta($, "og:site_name") ?? (cleanText($("title").first().text()) || undefined);

  const colors = counter();
  const themeColor = toHex(meta($, "theme-color") ?? "");
  if (themeColor && isBrandish(themeColor)) colors.add(themeColor, 25);
  $("style").each((_, el) => countColors($(el).text(), colors, 2));
  $("[style]").each((_, el) => countColors($(el).attr("style") ?? "", colors, 2));
  for (const css of stylesheets) countColors(css, colors, 1);

  const fonts = counter();
  $('link[href*="fonts.googleapis.com"]').each((_, el) => {
    for (const family of googleFontFamilies(absoluteUrl($(el).attr("href"), pageUrl) ?? "")) fonts.add(family, 10);
  });
  for (const css of [...$("style").toArray().map((el) => $(el).text()), ...stylesheets]) {
    for (const m of css.matchAll(/fonts\.googleapis\.com\/css2?\?[^'")\s]+/g)) {
      for (const family of googleFontFamilies(`https://${m[0]}`)) fonts.add(family, 10);
    }
    countFonts(css, fonts);
  }

  const logoUrl = findLogo($, pageUrl);
  const socials = findSocials($, pageUrl);
  const branding: Branding = {
    title,
    tagline: findTagline($, title),
    description: meta($, "description", "og:description"),
    logoUrl,
    faviconUrl: findFavicon($, pageUrl),
    colors: colors.top(5),
    fonts: fonts.top(4),
    services: findServices($),
    images: findImages($, pageUrl, logoUrl),
    socials,
    textSample: textSample($),
  };
  return branding;
}

/** Fill gaps in `base` (e.g. socials, services) from another page's branding. */
export function mergeBranding(base: Branding, extra: Branding): Branding {
  const services = [...new Set([...(base.services ?? []), ...(extra.services ?? [])])].slice(0, 12);
  return {
    ...base,
    socials: { ...extra.socials, ...base.socials },
    services,
    logoUrl: base.logoUrl ?? extra.logoUrl,
  };
}
