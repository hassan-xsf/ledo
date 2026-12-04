import { renderTemplate, type Settings } from "@/lib/settings";

/**
 * Products mode (Settings → Offer): leads are pitched our own tools instead of a demo site built for them.
 * No builder call; the lead's demoUrl is set to OFFER_URL so every "has a link, ready to send" check still holds.
 */
export const OFFER_URL = "https://quotes.kyne.dev";

export type PitchVariant = "A" | "B";
/** Even ids get A, odd get B: an even split with nothing stored. Stats group the same way. */
export const pitchVariant = (leadId: number): PitchVariant => (leadId % 2 === 0 ? "A" : "B");

const CODE_SPACE = 36 ** 4;
/**
 * 4-char code for a lead's pitch links (quotes.kyne.dev/k3x9): an affine scramble of id*2+kind mod 36^4, so it looks
 * random, never collides and needs no table. shortcut: ids must stay under 839,808; go to 5 chars past that.
 */
export function leadCode(kind: "website" | "social", id: number): string {
  const n = BigInt(id * 2 + (kind === "social" ? 1 : 0));
  return Number((n * 1_000_003n + 777_777n) % BigInt(CODE_SPACE)).toString(36).padStart(4, "0");
}

/**
 * Our product links become https://quotes.kyne.dev/<code>. The landing pages beacon opens and unmuted plays to the
 * kyne_offers DB per code, and the contact form sends its page URL, so the Campaign page can tie views and form
 * sends back to the lead, its variant and its channel. (The first forms on 12-04 went out with ?r=w<id>.)
 */
export const tagLinks = (text: string, code: string) =>
  text.replace(/https:\/\/(quotes|posts)\.kyne\.dev\/?(?![\w/?#-])/g, `https://$1.kyne.dev/${code}`);

/** How they answer: a contact form has no reply thread, so it points at kyne.dev/contact. */
const REPLY = { form: "send me a note at kyne.dev/contact", chat: "reply here" } as const;

/** "hvac" -> "HVAC", "ac repair" -> "AC repair", "electrician" -> "electrical", unknown -> "service". */
export function nicheLabel(niche: string | null | undefined): string {
  // AI/Instagram niches read like "hvac services" or "roofing contractor": the template adds "companies" itself.
  const n = (niche ?? "").trim().toLowerCase().replace(/\s+(services?|compan(y|ies)|business(es)?|contractors?)$/, "");
  if (!n) return "service";
  return n === "electrician" ? "electrical" : n.replace(/\b(hvac|ac)\b/g, (s) => s.toUpperCase());
}

/**
 * The A/B pitch for one lead. `vars` needs firstName (or "there"), niche (raw) and senderName; email adds the
 * unsubscribe line. Plain template, never the AI: Hassan picked this exact copy.
 */
export function renderPitch(
  offer: Settings["offer"],
  leadId: number,
  vars: Record<string, string>,
  channel: "form" | "email" | "chat",
  ref: string,
): { subject: string; body: string; variant: PitchVariant } {
  const variant = pitchVariant(leadId);
  const v = { ...vars, niche: nicheLabel(vars.niche), reply: channel === "form" ? REPLY.form : REPLY.chat };
  let body = tagLinks(renderTemplate(variant === "A" ? offer.pitchA : offer.pitchB, v).replace(/\n{3,}/g, "\n\n").trim(), ref);
  if (channel === "email" && vars.unsubscribeUrl) body += `\n\nDon't want to hear from me again? ${vars.unsubscribeUrl}`;
  return { subject: renderTemplate(offer.subject, v).replace(/\s+/g, " ").trim(), body, variant };
}
