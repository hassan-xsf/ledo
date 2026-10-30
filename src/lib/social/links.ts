import type { SocialChannel } from "@/lib/types";

/** Deep links the intern's "Open" button uses. Client-safe (no server imports). */

export interface ChannelLead {
  platform: "instagram" | "facebook";
  handle: string;
  whatsapp: string | null;
  facebookPage: string | null;
  businessEmail: string | null;
}

export function channelTarget(channel: SocialChannel, lead: ChannelLead): string | null {
  switch (channel) {
    case "whatsapp":
      return lead.whatsapp;
    case "messenger":
      return lead.platform === "facebook" ? lead.handle : lead.facebookPage;
    case "instagram":
      return lead.platform === "instagram" ? lead.handle : null;
    case "email":
      return lead.businessEmail;
  }
}

export function deepLink(channel: SocialChannel, lead: ChannelLead, text: string, subject = ""): string | null {
  const target = channelTarget(channel, lead);
  if (!target) return null;
  switch (channel) {
    case "whatsapp":
      return `https://wa.me/${target}?text=${encodeURIComponent(text)}`;
    case "messenger":
      return `https://m.me/${encodeURIComponent(target)}`;
    case "instagram":
      return `https://ig.me/m/${encodeURIComponent(target)}`;
    case "email":
      return `mailto:${target}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(text)}`;
  }
}

export const CHANNEL_LABEL: Record<SocialChannel, { badge: string; open: string }> = {
  whatsapp: { badge: "WhatsApp", open: "Open WhatsApp" },
  messenger: { badge: "Messenger", open: "Open Messenger" },
  instagram: { badge: "Instagram DM", open: "Open DM" },
  email: { badge: "Email", open: "Open email" },
};
