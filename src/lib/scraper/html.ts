import type { CheerioAPI } from "cheerio";
import type { AnyNode, Element } from "domhandler";

/** Tags whose content is never visible copy. */
const NON_TEXT_TAGS = new Set(["script", "style", "noscript", "template", "svg", "iframe", "head", "object"]);

/** Resolve `href` against `base`; null for javascript:, data:, empty or invalid URLs. */
export function absoluteUrl(href: string | undefined | null, base: string): string | null {
  const raw = href?.trim();
  if (!raw || /^(javascript|data|about|blob):/i.test(raw)) return null;
  try {
    const u = new URL(raw, base);
    return /^https?:$/.test(u.protocol) ? u.toString() : null;
  } catch {
    return null;
  }
}

/** Collapse whitespace and trim. */
export function cleanText(text: string | undefined | null): string {
  return (text ?? "").replace(/\s+/g, " ").trim();
}

/** Hostname without "www.", lowercased. */
export function hostOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return "";
  }
}

/** True if `url` is on `domain` or one of its subdomains. */
export function isSameSite(url: string, domain: string): boolean {
  const host = hostOf(url);
  return host === domain || host.endsWith(`.${domain}`);
}

/**
 * Visible text under `root`, with a space between every text node so adjacent
 * cells/spans don't run together. `skip` adds tags/elements to leave out.
 */
export function visibleText(
  $: CheerioAPI,
  root: AnyNode | AnyNode[],
  skip: (el: Element) => boolean = () => false,
): string {
  const parts: string[] = [];
  const walk = (node: AnyNode) => {
    if (node.type === "text") {
      parts.push(node.data);
      return;
    }
    if (node.type !== "tag" && node.type !== "root") return;
    if (node.type === "tag" && (NON_TEXT_TAGS.has(node.name) || skip(node))) return;
    for (const child of node.children) walk(child);
  };
  for (const node of Array.isArray(root) ? root : [root]) walk(node);
  return cleanText(parts.join(" "));
}

/** Every JSON-LD object on the page, flattened (arrays and @graph unwrapped). */
export function jsonLdObjects($: CheerioAPI): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  const add = (value: unknown) => {
    if (Array.isArray(value)) value.forEach(add);
    else if (value && typeof value === "object") {
      const obj = value as Record<string, unknown>;
      out.push(obj);
      if (obj["@graph"]) add(obj["@graph"]);
    }
  };
  $('script[type="application/ld+json"]').each((_, el) => {
    try {
      add(JSON.parse($(el).text()));
    } catch {
      // Malformed JSON-LD is common; ignore it.
    }
  });
  return out;
}

/** Recursively collect string values of `key` from a JSON-LD tree. */
export function findJsonLdValues(value: unknown, key: string, out: string[] = [], depth = 0): string[] {
  if (depth > 8 || !value || typeof value !== "object") return out;
  if (Array.isArray(value)) {
    for (const v of value) findJsonLdValues(v, key, out, depth + 1);
    return out;
  }
  for (const [k, v] of Object.entries(value)) {
    if (k === key) {
      if (typeof v === "string") out.push(v);
      else if (v && typeof v === "object" && typeof (v as { url?: unknown }).url === "string") {
        out.push((v as { url: string }).url);
      }
    }
    if (v && typeof v === "object") findJsonLdValues(v, key, out, depth + 1);
  }
  return out;
}

/** Ancestors of `el` up to `levels` deep (closest first). */
export function ancestors(el: Element, levels: number): Element[] {
  const out: Element[] = [];
  let node = el.parent;
  while (node && node.type === "tag" && out.length < levels) {
    out.push(node);
    node = node.parent;
  }
  return out;
}
