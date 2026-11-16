export type EmailRoute = "smtp" | "mailbox";

/** A sender's daily share is spread over about this long: gap between its emails = this / its cap. */
export const EMAIL_SPREAD_MINUTES = 150;

/** A free sender now, or why not: the day's caps are used up, or every sender is in its gap for `waitMin` more. */
export type EmailSlot = { via: EmailRoute } | { via: null; capped: true } | { via: null; capped: false; waitMin: number };

export interface RouteState {
  via: EmailRoute;
  cap: number;
  /** Sent today. */
  sent: number;
  /** Epoch ms of its last send (or slot handed out), 0 if none. */
  last: number;
}

/** Pick the free sender with the smaller share used; `noGap` ignores the gaps (caps still apply). */
export function pickEmailSlot(routes: RouteState[], now: number, noGap = false): EmailSlot {
  const open = routes
    .filter((r) => r.cap > 0 && r.sent < r.cap)
    .map((r) => ({ ...r, waitMs: noGap ? 0 : r.last + (EMAIL_SPREAD_MINUTES / r.cap) * 60_000 - now }));
  if (open.length === 0) return { via: null, capped: true };
  const free = open.filter((r) => r.waitMs <= 0).sort((a, b) => a.sent / a.cap - b.sent / b.cap)[0];
  if (!free) return { via: null, capped: false, waitMin: Math.ceil(Math.min(...open.map((r) => r.waitMs)) / 60_000) };
  return { via: free.via };
}
