// Mirrors the API contract in ../EXTENSION.md.
export type PageKind = "website" | "instagram" | "facebook" | "unsupported";
export type SourceKind = Exclude<PageKind, "unsupported">;
export type Channel = "instagram" | "messenger" | "whatsapp" | "email";

export type Page = { kind: PageKind; handle?: string; domain?: string; name?: string };

export type Stage =
  | "queued" | "reading" | "building" | "drafting" | "ready"
  | "contacted" | "replied" | "closed" | "failed" | "rejected" | "skipped";

export type LeadCard = {
  kind: "website" | "social";
  id: number;
  name: string;
  platform?: "instagram" | "facebook";
  handle?: string;
  domain?: string;
  url: string;
  status: string;
  stage: Stage;
  stageLabel: string;
  demoUrl: string | null;
  draftReady: boolean;
  channel: string | null;
  followers: number | null;
  niche: string | null;
  error: string | null;
  claimedBy: string | null;
  contactedAt: string | null;
  contactedBy: string | null;
  createdAt: string;
  viewedDemo?: boolean; // contacted lead that really opened its demo: stage "ready", draft is the follow-up
  viewer?: Viewer; // viewed-demo leads: what we know and how to reach them
  contactForm?: ContactForm; // handoff leads only: the form a person finishes
};

/** A warm lead: opened the demo after our message (server: src/lib/outreach/viewers.ts). */
export type Viewer = {
  views: number;
  firstAt: string;
  lastAt: string;
  device: string;
  place: string;
  via: string;
  contactedAt: string | null;
  whatsapp: string | null; // digits, country code first
  instagram: string | null;
  facebook: string | null;
  signals: string[]; // best move first
};

export type ContactForm = {
  pageUrl: string;
  selector: string;
  fields: { selector: string; name?: string; label?: string; type: string; required: boolean; role: string }[];
  hasCaptcha: boolean;
  captchaType?: string;
};

/** What Fill types into a contact form (sender profile + AI draft). */
export type FormValues = {
  name: string; firstName: string; lastName: string; email: string; phone: string;
  company: string; website: string; subject: string; message: string; zip?: string;
};

export type Snapshot = {
  title?: string;
  description?: string;
  siteName?: string;
  ogImage?: string;
  favicon?: string;
  logo?: string;
  images?: string[];
  colors?: string[];
  text?: string;
  emails?: string[];
  phones?: string[];
  socials?: string[];
  profile?: { name?: string; bio?: string; followers?: number; avatar?: string };
};

/** Products mode sets a lead's demoUrl to our own pitch page; it's not a demo built for them. */
export const isOfferUrl = (url: string) => /^https:\/\/(quotes|posts)\.kyne\.dev\b/.test(url);

export type Me = {
  user: string;
  role: "admin" | "intern";
  enabled: boolean;
  niches: { name: string; theme: string }[];
  demoDomain: string;
  /** Settings → Offer = products: we pitch our own tools, nothing is built, no demo links. */
  products?: boolean;
};

export type Auth = { serverUrl: string; token: string; user: string; role: "admin" | "intern" };
export type Build = { kind: LeadCard["kind"]; id: number; name: string };

/** Everything the extension keeps in chrome.storage.local. */
export type Store = {
  auth?: Auth;
  serverUrl?: string; // remembered across sign-outs
  on?: boolean; // Ledo mode switch; undefined = on
  disabled?: boolean; // admin switched the extension off
  builds?: Build[]; // in-flight recreates the service worker keeps polling
};

export const IN_PROGRESS: Stage[] = ["queued", "reading", "building", "drafting"];
