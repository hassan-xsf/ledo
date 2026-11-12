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
