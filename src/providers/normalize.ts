/**
 * Loose field picking for scraper output. Apify actors (official and
 * community) name the same thing differently, so we try a list of keys.
 */

type Obj = Record<string, unknown>;

export function obj(v: unknown): Obj {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {};
}

/** Value at a dotted path, e.g. "edge_followed_by.count". */
export function at(o: unknown, path: string): unknown {
  let cur: unknown = o;
  for (const key of path.split(".")) {
    if (cur === null || cur === undefined) return undefined;
    cur = (cur as Obj)[key];
  }
  return cur;
}

export function str(o: unknown, paths: string[]): string | undefined {
  for (const p of paths) {
    const v = at(o, p);
    if (typeof v === "string" && v.trim()) return v.trim();
    if (typeof v === "number") return String(v);
  }
  return undefined;
}

/** Numbers, or strings like "14.2K" / "1,204" / "2.1M followers". */
export function num(o: unknown, paths: string[]): number | undefined {
  for (const p of paths) {
    const v = at(o, p);
    if (typeof v === "number" && Number.isFinite(v)) return v;
    if (typeof v === "string") {
      const n = parseCount(v);
      if (n !== undefined) return n;
    }
  }
  return undefined;
}

export function bool(o: unknown, paths: string[]): boolean | undefined {
  for (const p of paths) {
    const v = at(o, p);
    if (typeof v === "boolean") return v;
  }
  return undefined;
}

export function arr(o: unknown, paths: string[]): unknown[] {
  for (const p of paths) {
    const v = at(o, p);
    if (Array.isArray(v)) return v;
  }
  return [];
}

export function parseCount(s: string): number | undefined {
  const m = /([\d.,]+)\s*([kmb])?/i.exec(s.replace(/\s+/g, " "));
  if (!m) return undefined;
  const base = Number(m[1].replace(/,/g, ""));
  if (!Number.isFinite(base)) return undefined;
  const mult = { k: 1e3, m: 1e6, b: 1e9 }[m[2]?.toLowerCase() as "k" | "m" | "b"] ?? 1;
  return Math.round(base * mult);
}

/** ISO string from a unix timestamp (s or ms) or a date string. */
export function isoDate(v: unknown): string | undefined {
  if (typeof v === "number") return new Date(v < 1e12 ? v * 1000 : v).toISOString();
  if (typeof v === "string" && v.trim()) {
    const d = new Date(/^\d+$/.test(v) ? Number(v) * (v.length <= 10 ? 1000 : 1) : v);
    return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
  }
  return undefined;
}

/** Usernames from [{username}] / ["name"] / [{user:{username}}] lists. */
export function usernames(list: unknown[]): string[] {
  const out: string[] = [];
  for (const item of list) {
    const u = typeof item === "string" ? item : str(item, ["username", "user.username", "node.user.username", "ownerUsername"]);
    if (u) out.push(u.replace(/^@/, "").toLowerCase());
  }
  return [...new Set(out)];
}
