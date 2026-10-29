/**
 * Tiny 5-field cron helper for display: a human description and the next
 * fire time. Supports *, n, a-b, a,b and step (/n) forms. Server-local time,
 * matching node-cron in the worker.
 */

const RANGES: [number, number][] = [
  [0, 59], // minute
  [0, 23], // hour
  [1, 31], // day of month
  [1, 12], // month
  [0, 6], // day of week (7 folds to 0)
];

function parseField(field: string, [min, max]: [number, number], dow = false): Set<number> | null {
  const out = new Set<number>();
  for (const part of field.split(",")) {
    const [rangePart, stepPart] = part.split("/");
    const step = stepPart ? Number(stepPart) : 1;
    if (!Number.isInteger(step) || step < 1) return null;
    let lo: number;
    let hi: number;
    if (rangePart === "*") {
      lo = min;
      hi = max;
    } else if (rangePart.includes("-")) {
      [lo, hi] = rangePart.split("-").map(Number);
    } else {
      lo = Number(rangePart);
      hi = stepPart ? max : lo;
    }
    if (!Number.isInteger(lo) || !Number.isInteger(hi)) return null;
    for (let v = lo; v <= hi; v += step) out.add(dow && v === 7 ? 0 : v);
  }
  return out;
}

export function nextCronRun(expr: string, from = new Date()): Date | null {
  const fields = expr.trim().split(/\s+/);
  if (fields.length !== 5) return null;
  const sets = fields.map((f, i) => parseField(f, RANGES[i], i === 4));
  if (sets.some((s) => !s)) return null;
  const [mins, hours, doms, months, dows] = sets as Set<number>[];
  const domAny = fields[2] === "*";
  const dowAny = fields[4] === "*";

  const d = new Date(from);
  d.setSeconds(0, 0);
  d.setMinutes(d.getMinutes() + 1);
  // Scan minute by minute for up to ~8 days; plenty for dashboard schedules.
  for (let i = 0; i < 60 * 24 * 8; i++) {
    const dayOk =
      domAny && dowAny
        ? true
        : domAny
          ? dows.has(d.getDay())
          : dowAny
            ? doms.has(d.getDate())
            : doms.has(d.getDate()) || dows.has(d.getDay());
    if (months.has(d.getMonth() + 1) && dayOk && hours.has(d.getHours()) && mins.has(d.getMinutes())) {
      return d;
    }
    d.setMinutes(d.getMinutes() + 1);
  }
  return null;
}

const pad = (n: number) => String(n).padStart(2, "0");
const plural = (n: number, unit: string) => (n === 1 ? unit : `${n} ${unit}s`);

export function describeCron(expr: string): string {
  const f = expr.trim().split(/\s+/);
  if (f.length !== 5) return expr;
  const [m, h, dom, mon, dow] = f;
  const everyDay = dom === "*" && mon === "*" && dow === "*";
  const isNum = (s: string) => /^\d+$/.test(s);
  const step = (s: string) => /^\*\/(\d+)$/.exec(s)?.[1];

  if (everyDay) {
    if (m === "*" && h === "*") return "Every minute";
    const ms = step(m);
    if (ms && h === "*") return `Every ${plural(Number(ms), "minute")}`;
    if (isNum(m) && h === "*") return Number(m) === 0 ? "Every hour, on the hour" : `Hourly at :${pad(Number(m))}`;
    const hs = step(h);
    if (hs && isNum(m)) {
      return `Every ${plural(Number(hs), "hour")}${Number(m) === 0 ? "" : ` at :${pad(Number(m))}`}`;
    }
    if (isNum(m) && isNum(h)) return `Daily at ${pad(Number(h))}:${pad(Number(m))}`;
  }
  if (dom === "*" && mon === "*" && dow === "1-5" && isNum(m) && isNum(h)) {
    return `Weekdays at ${pad(Number(h))}:${pad(Number(m))}`;
  }
  return `Cron ${expr}`;
}
