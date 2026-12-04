/** Where a lead is, so scheduled outreach lands in their working hours and not the worker's. */

const E = "America/New_York", C = "America/Chicago", M = "America/Denver", P = "America/Los_Angeles";
// ponytail: one zone per state (the big one); El Paso, the Florida panhandle etc. are an hour off. Add overrides if it matters.
const US_STATE: Record<string, string> = {
  CT: E, DE: E, DC: E, FL: E, GA: E, IN: E, KY: E, ME: E, MD: E, MA: E, MI: E, NH: E, NJ: E, NY: E, NC: E, OH: E, PA: E, RI: E, SC: E, VT: E, VA: E, WV: E,
  AL: C, AR: C, IL: C, IA: C, KS: C, LA: C, MN: C, MS: C, MO: C, NE: C, ND: C, OK: C, SD: C, TN: C, TX: C, WI: C,
  AZ: "America/Phoenix", CO: M, ID: M, MT: M, NM: M, UT: M, WY: M,
  CA: P, NV: P, OR: P, WA: P, AK: "America/Anchorage", HI: "Pacific/Honolulu",
};
const COUNTRY: [RegExp, string][] = [
  [/\b(uk|united kingdom|england|scotland|wales)$/i, "Europe/London"],
  [/\bireland$/i, "Europe/Dublin"],
  [/\bcanada$/i, "America/Toronto"],
  [/\baustralia$/i, "Australia/Sydney"],
  [/\bnew zealand$/i, "Pacific/Auckland"],
  [/\b(germany|france|spain|italy|netherlands)$/i, "Europe/Berlin"],
  [/\bsouth africa$/i, "Africa/Johannesburg"],
  [/\bindia$/i, "Asia/Kolkata"],
  [/\b(uae|united arab emirates)$/i, "Asia/Dubai"],
];

/** IANA zone from a one-line address ("…, Austin, TX 78701" or "…, Leeds LS1 4AB, UK"), or null when unsure. */
export function leadTimeZone(address: string | null | undefined): string | null {
  if (!address) return null;
  const a = address.trim();
  const state = /,\s*([A-Z]{2})(?:\s+\d{5}(?:-\d{4})?)?(?:,\s*(?:USA?|United States))?$/.exec(a)?.[1];
  if (state && US_STATE[state]) return US_STATE[state];
  return COUNTRY.find(([re]) => re.test(a))?.[1] ?? null;
}

/** Hour 0-23 in `timeZone`; the machine's own clock when none is given. */
export function localHour(now: Date, timeZone?: string | null): number {
  if (!timeZone) return now.getHours();
  return Number(new Intl.DateTimeFormat("en-US", { hour: "numeric", hourCycle: "h23", timeZone }).format(now));
}

/** True if it is Sunday in `timeZone` (the machine's own clock when none is given). */
export function isSunday(now: Date, timeZone?: string | null): boolean {
  if (!timeZone) return now.getDay() === 0;
  return new Intl.DateTimeFormat("en-US", { weekday: "short", timeZone }).format(now) === "Sun";
}

type SendWindow = { sendWindowStartHour: number; sendWindowEndHour: number };

/** True if `now` falls in [start, end) local hours (in `timeZone`, else Eastern), never on Sunday. Supports windows that wrap midnight. */
export function inSendWindow(now: Date, limits: SendWindow, timeZone?: string | null): boolean {
  // shortcut: no address = Eastern (campaigns are all US; the worker clock is UTC, which sent 5h early). Upgrade if campaigns go abroad.
  timeZone ||= "America/New_York";
  if (isSunday(now, timeZone)) return false; // Hassan: nothing goes out on Sunday.
  const h = localHour(now, timeZone);
  const { sendWindowStartHour: start, sendWindowEndHour: end } = limits;
  if (start === end) return true;
  return start < end ? h >= start && h < end : h >= start || h < end;
}

/** Split claimed leads: up to `room` inside their own send window to contact now, the closed ones, and open spares. */
export function pickOpen<T extends { address: string | null }>(pool: T[], now: Date, limits: SendWindow, room: number) {
  const open = pool.filter((l) => inSendWindow(now, limits, leadTimeZone(l.address)));
  return { batch: open.slice(0, room), spare: open.slice(room), closed: pool.filter((l) => !open.includes(l)) };
}
