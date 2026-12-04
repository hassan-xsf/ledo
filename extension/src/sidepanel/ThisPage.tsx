import { useEffect, useRef, useState } from "react";
import {
  Check, ClipboardPen, Copy, ExternalLink, Flame, Link2, MessageCircle, MessageSquare, MousePointerClick, PartyPopper, RefreshCw, Send, SkipForward, TriangleAlert, Users, Wand2,
} from "lucide-react";
import { ApiError, call } from "../api";
import { canComment, dmChannel, startComment, startDm, tabLoaded, type DmChannel, type LeadUpdate } from "../dm";
import { fillContactForm, watchFormSent, type FormSent } from "../fill";
import { ViewedDemo } from "./QueueList";
import { extractSnapshot } from "../snapshot";
import { addBuild, removeBuild } from "../storage";
import { IN_PROGRESS, isOfferUrl, type Channel, type ContactForm, type FormValues, type LeadCard, type Me, type Page, type Snapshot, type SourceKind } from "../types";
import {
  Avatar, Button, CHANNELS, Card, ErrorBox, Field, IconButton, PlatformIcon, Skeleton, Spinner, StagePill,
  copyText, cx, defaultChannel, fmtFollowers, inputCls, leadPlatform, openTab, useToast,
} from "./ui";

type ActiveTab = { id: number; url: string };

/** Active tab of this window; re-reads (debounced) on tab switch and URL change, including SPA navigations. */
function useActiveTab() {
  const [tab, setTab] = useState<ActiveTab | null>(null);
  useEffect(() => {
    let timer: number | undefined;
    const read = () => {
      clearTimeout(timer);
      timer = window.setTimeout(async () => {
        const [t] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (t?.id == null) return;
        setTab((prev) => (prev && prev.id === t.id && prev.url === (t.url ?? "") ? prev : { id: t.id!, url: t.url ?? "" }));
      }, 350);
    };
    const onUpdated = (_id: number, info: chrome.tabs.OnUpdatedInfo) => (info.url || info.status === "complete") && read();
    read();
    chrome.tabs.onActivated.addListener(read);
    chrome.tabs.onUpdated.addListener(onUpdated);
    return () => {
      clearTimeout(timer);
      chrome.tabs.onActivated.removeListener(read);
      chrome.tabs.onUpdated.removeListener(onUpdated);
    };
  }, []);
  return tab;
}

type Lookup = { state: "loading" } | { state: "error"; message: string } | { state: "done"; page: Page };

/** A lead opened with one-press DM: This page keeps showing it while that tab is inside the chat. */
export type Pinned = { tabId: number; kind: LeadCard["kind"]; id: number };
// WhatsApp Web and m.me too: a viewed-demo follow-up opens there, and the panel keeps showing the lead.
const CHAT_HOST = /^https:\/\/((www|web|api)\.)?(instagram|facebook|messenger|whatsapp)\.com\/|^https:\/\/(wa|m)\.me\//;

export function ThisPage({
  me, dm, onDm, onNext, onManualSent,
}: { me: Me; dm: Pinned | null; onDm: (p: Pinned) => void; onNext: (from: LeadCard) => Promise<void>; onManualSent?: (l: LeadCard) => void }) {
  const tab = useActiveTab();
  const [lookup, setLookup] = useState<Lookup>({ state: "loading" });
  const [lead, setLead] = useState<LeadCard | null>(null);
  const [nonce, setNonce] = useState(0);
  const toast = useToast();
  const lastRecreate = useRef<RecreateArgs | null>(null);
  const shown = useRef("");

  useEffect(() => {
    if (!tab) return;
    let stale = false;
    // Same tab, same site (a form's thank-you route, an SPA path change): look up quietly so the open lead and its form keep their state.
    const site = `${tab.id}|${/^https?:\/\/([^/]+)/.exec(tab.url)?.[1] ?? tab.url}`;
    const quiet = site === shown.current && lookup.state === "done" && !CHAT_HOST.test(tab.url);
    shown.current = site;
    if (!quiet) setLead(null);
    if (!/^https?:\/\//.test(tab.url)) {
      setLookup({ state: "done", page: { kind: "unsupported" } });
      return;
    }
    if (!quiet) setLookup({ state: "loading" });
    call<{ page: Page; lead: LeadCard | null }>(`/api/ext/lookup?url=${encodeURIComponent(tab.url)}`)
      .then(async (r) => {
        if (!r.lead && dm?.tabId === tab.id && CHAT_HOST.test(tab.url)) {
          const { lead: pinned } = await call<{ lead: LeadCard }>(`/api/ext/leads/${dm.kind}/${dm.id}`);
          r = { page: { kind: pinned.kind === "website" ? "website" : (pinned.platform ?? "instagram"), handle: pinned.handle, domain: pinned.domain, name: pinned.name }, lead: pinned };
        }
        if (stale) return;
        setLookup({ state: "done", page: r.page });
        setLead(r.lead);
      })
      .catch((e) => !stale && setLookup({ state: "error", message: e.message }));
    return () => void (stale = true);
  }, [tab?.id, tab?.url, nonce, dm]);

  // The service worker recorded a one-press send: show it as sent.
  useEffect(() => {
    const on = (m: LeadUpdate) => {
      if (m?.type !== "ledo-lead") return;
      setLead((cur) => (cur && cur.kind === m.lead.kind && cur.id === m.lead.id ? m.lead : cur));
      toast(`Sent to ${m.lead.name}. Marked sent.`);
    };
    chrome.runtime.onMessage.addListener(on);
    return () => chrome.runtime.onMessage.removeListener(on);
  }, [toast]);

  async function recreate(args: RecreateArgs) {
    lastRecreate.current = args;
    let snapshot: Snapshot | undefined;
    try {
      const [res] = await chrome.scripting.executeScript({ target: { tabId: args.tabId }, func: extractSnapshot });
      snapshot = res?.result as Snapshot | undefined;
    } catch {
      /* page can't be scripted (store pages, PDFs…): Ledo scrapes it server-side instead */
    }
    try {
      const r = await call<{ lead: LeadCard }>("/api/ext/recreate", {
        body: { url: args.url, kind: args.kind, niche: args.niche || undefined, slug: args.slug || undefined, snapshot },
      });
      await addBuild({ kind: r.lead.kind, id: r.lead.id, name: r.lead.name });
      setLead(r.lead);
    } catch (e) {
      if (e instanceof ApiError && e.code === "already_a_lead" && e.data?.lead) return setLead(e.data.lead);
      throw e;
    }
  }

  if (!tab || lookup.state === "loading")
    return (
      <div className="space-y-3">
        <div className="flex items-center gap-3 p-1">
          <Skeleton className="h-10 w-10 rounded-lg" />
          <div className="flex-1 space-y-2">
            <Skeleton className="h-3.5 w-2/3" />
            <Skeleton className="h-3 w-1/3" />
          </div>
        </div>
        <Skeleton className="h-48" />
      </div>
    );

  if (lookup.state === "error")
    return (
      <div className="space-y-3">
        <ErrorBox>{lookup.message}</ErrorBox>
        <Button onClick={() => setNonce((n) => n + 1)}>
          <RefreshCw className="h-4 w-4" /> Try again
        </Button>
      </div>
    );

  const page = lookup.page;
  if (page.kind === "unsupported")
    return (
      <div className="flex animate-fade-in flex-col items-center px-4 py-14 text-center">
        <div className="flex h-12 w-12 items-center justify-center rounded-full bg-surface-2 ring-1 ring-border-strong">
          <MousePointerClick className="h-5 w-5 text-muted" />
        </div>
        <h2 className="mt-4 text-[15px] font-semibold">Nothing to do here</h2>
        <p className="mt-1 max-w-[260px] text-[13px] text-muted">Open a business's website, Instagram profile or Facebook page.</p>
      </div>
    );

  return (
    <div className="space-y-3">
      <PageStrip page={page} />
      {lead ? (
        <LeadView
          key={`${lead.kind}:${lead.id}`}
          lead={lead}
          me={me}
          onLead={setLead}
          onDm={onDm}
          onNext={onNext}
          onManualSent={onManualSent}
          onRetry={() => recreate(lastRecreate.current ?? { tabId: tab.id, url: tab.url, kind: page.kind as SourceKind, niche: "", slug: "" })}
        />
      ) : (
        <RecreateCard key={tab.url} page={page} me={me} onSubmit={(a) => recreate({ ...a, tabId: tab.id, url: tab.url })} />
      )}
    </div>
  );
}

const pageTitle = (p: Page) => p.name || (p.handle ? `@${p.handle}` : p.domain) || "This page";
const KIND_LABEL: Record<SourceKind, string> = { website: "Website", instagram: "Instagram", facebook: "Facebook" };

function PageStrip({ page }: { page: Page }) {
  const sub = page.kind === "website" ? page.domain : page.handle ? `@${page.handle}` : undefined;
  return (
    <div className="flex animate-fade-in items-center gap-2.5 px-1 text-xs text-muted">
      <span className="flex h-6 w-6 items-center justify-center rounded-md bg-surface-2 ring-1 ring-border">
        <PlatformIcon kind={page.kind} className="h-3.5 w-3.5" />
      </span>
      <span className="truncate">
        {KIND_LABEL[page.kind as SourceKind]} {sub && <span className="text-subtle">· {sub}</span>}
      </span>
    </div>
  );
}

/* ---------- recreate ---------- */

type RecreateArgs = { tabId: number; url: string; kind: SourceKind; niche: string; slug: string };

export const sanitizeSlug = (s: string) =>
  s.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/-{2,}/g, "-").replace(/^-+/, "").slice(0, 32);

function RecreateCard({ page, me, onSubmit }: { page: Page; me: Me; onSubmit: (a: Omit<RecreateArgs, "tabId" | "url">) => Promise<void> }) {
  const [kind, setKind] = useState<SourceKind>(page.kind as SourceKind);
  const [niche, setNiche] = useState("");
  const [slug, setSlug] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const autoSlug = sanitizeSlug(`${pageTitle(page).replace(/^@/, "").slice(0, 26)}-demo`).replace(/-+$/, "") || "auto";
  const finalSlug = slug.replace(/-+$/, "");

  async function submit() {
    if (finalSlug && finalSlug.length < 3) return setError("Custom link needs at least 3 characters.");
    setBusy(true);
    setError(null);
    try {
      await onSubmit({ kind, niche, slug: finalSlug });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  }

  return (
    <Card className="overflow-hidden">
      <div className="border-b border-border bg-[radial-gradient(ellipse_at_top_left,rgb(52_211_153/.10),transparent_70%)] p-4">
        <div className="flex items-start gap-3">
          <Avatar name={pageTitle(page)} className="h-10 w-10 text-base" />
          <div className="min-w-0">
            <div className="truncate font-semibold">{pageTitle(page)}</div>
            <div className="text-xs text-muted">{me.products ? "Not a lead yet. Add them and Ledo writes the pitch." : "Not a lead yet. Build them a demo site."}</div>
          </div>
        </div>
      </div>
      <div className="space-y-4 p-4">
        <Field label={me.products ? "Lead from" : "Build from"}>
          <div className="grid grid-cols-3 gap-1 rounded-lg bg-surface-2 p-1 ring-1 ring-border">
            {(Object.keys(KIND_LABEL) as SourceKind[]).map((k) => (
              <button
                key={k}
                type="button"
                onClick={() => setKind(k)}
                className={cx(
                  "flex h-7 items-center justify-center gap-1.5 rounded-md text-xs font-medium transition-all",
                  kind === k ? "bg-surface-3 text-fg shadow-panel ring-1 ring-border-strong" : "text-muted hover:text-fg",
                )}
              >
                <PlatformIcon kind={k} className="h-3.5 w-3.5" />
                {KIND_LABEL[k]}
              </button>
            ))}
          </div>
        </Field>
        <Field label="Niche">
          <select className={cx(inputCls, "cursor-pointer")} value={niche} onChange={(e) => setNiche(e.target.value)}>
            <option value="">Auto</option>
            {me.niches.map((n) => (
              <option key={n.name} value={n.name}>
                {n.name}
              </option>
            ))}
          </select>
        </Field>
        {!me.products && <Field
          label="Custom link"
          hint={
            <span className="flex min-w-0 items-center gap-1.5">
              <Link2 className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate font-mono text-2xs">
                https://<span className={finalSlug ? "text-accent" : "text-muted"}>{finalSlug || autoSlug}</span>.{me.demoDomain}
              </span>
            </span>
          }
        >
          <input
            className={cx(inputCls, "font-mono")}
            value={slug}
            onChange={(e) => setSlug(sanitizeSlug(e.target.value))}
            placeholder="Leave blank for auto"
            spellCheck={false}
            maxLength={32}
          />
        </Field>}
        {error && <ErrorBox>{error}</ErrorBox>}
        <Button variant="primary" size="lg" className="w-full" loading={busy} onClick={submit}>
          {!busy && <Wand2 className="h-4 w-4" />}
          {busy ? "Reading the page…" : me.products ? "Add lead" : "Recreate website"}
        </Button>
      </div>
    </Card>
  );
}

/* ---------- lead ---------- */

const STEPS = ["Reading", "Building", "Drafting", "Ready"];
const stepIndex = (s: LeadCard["stage"]) => (s === "building" ? 1 : s === "drafting" ? 2 : IN_PROGRESS.includes(s) ? 0 : 3);

function Stepper({ lead }: { lead: LeadCard }) {
  const at = stepIndex(lead.stage);
  return (
    <div className="animate-fade-in">
      <div className="relative h-1 overflow-hidden rounded-full bg-surface-3">
        <div className="absolute inset-y-0 left-0 rounded-full bg-accent/70 transition-all duration-700" style={{ width: `${((at + 0.5) / STEPS.length) * 100}%` }} />
        <div className="absolute inset-y-0 w-1/3 animate-indet bg-gradient-to-r from-transparent via-white/25 to-transparent" />
      </div>
      <ol className="mt-4 grid grid-cols-4 gap-1">
        {STEPS.map((s, i) => (
          <li key={s} className="flex flex-col items-center gap-1.5 text-center">
            <span
              className={cx(
                "flex h-7 w-7 items-center justify-center rounded-full ring-1 transition-all duration-300",
                i < at && "bg-accent text-accent-fg ring-accent",
                i === at && "bg-accent/10 text-accent ring-accent/50",
                i > at && "bg-surface-2 text-subtle ring-border",
              )}
            >
              {i < at ? <Check className="h-3.5 w-3.5" /> : i === at ? <Spinner className="h-3.5 w-3.5" /> : <span className="text-2xs">{i + 1}</span>}
            </span>
            <span className={cx("text-2xs", i <= at ? "text-fg" : "text-subtle")}>{s}</span>
          </li>
        ))}
      </ol>
      <p key={lead.stageLabel} className="mt-4 animate-fade-in text-center text-[13px] text-muted">
        {lead.stageLabel || "Working…"}
      </p>
      <p className="mt-1 text-center text-2xs text-subtle">You can close the panel. Ledo will notify you when it's ready.</p>
    </div>
  );
}

function DemoPreview({ url, celebrate }: { url: string; celebrate: boolean }) {
  const toast = useToast();
  const host = url.replace(/^https?:\/\//, "").replace(/\/$/, "");
  return (
    <div className={cx("overflow-hidden rounded-lg border border-border bg-surface-2", celebrate && "animate-glow")}>
      <div className="flex items-center gap-1.5 border-b border-border px-2.5 py-1.5">
        <span className="h-2 w-2 rounded-full bg-tone-red/60" />
        <span className="h-2 w-2 rounded-full bg-tone-amber/60" />
        <span className="h-2 w-2 rounded-full bg-tone-green/60" />
        <span className="ml-1.5 min-w-0 flex-1 truncate rounded bg-surface-3 px-2 font-mono text-2xs text-muted">{host}</span>
        <IconButton
          aria-label="Copy demo link"
          title="Copy link"
          className="h-6 w-6"
          onClick={() => copyText(url).then(() => toast("Demo link copied"), (e) => toast(e.message, "error"))}
        >
          <Copy className="h-3.5 w-3.5" />
        </IconButton>
      </div>
      <div className="flex items-center justify-between gap-3 bg-[radial-gradient(ellipse_at_bottom_right,rgb(52_211_153/.12),transparent_70%)] px-3 py-4">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 text-[13px] font-medium">
            {celebrate ? <PartyPopper className="h-4 w-4 animate-pop text-accent" /> : <span className="h-1.5 w-1.5 rounded-full bg-accent" />}
            {celebrate ? "Demo is live" : "Demo site"}
          </div>
          <div className="truncate text-2xs text-subtle">{host}</div>
        </div>
        <Button onClick={() => openTab(url)} className="shrink-0">
          <ExternalLink className="h-4 w-4" /> Open demo
        </Button>
      </div>
    </div>
  );
}

function LeadView({
  lead, me, onLead, onDm, onNext, onManualSent, onRetry,
}: {
  lead: LeadCard;
  me: Me;
  onLead: (l: LeadCard) => void;
  onDm: (p: Pinned) => void;
  onNext: (from: LeadCard) => Promise<void>;
  /** Autopilot: a send recorded here moves on to the next lead. */
  onManualSent?: (l: LeadCard) => void;
  onRetry: () => Promise<void>;
}) {
  const toast = useToast();
  const building = IN_PROGRESS.includes(lead.stage);
  const [celebrate, setCelebrate] = useState(false);
  const [channel, setChannel] = useState<Channel>(defaultChannel(lead));
  const [text, setText] = useState("");
  const [subject, setSubject] = useState<string | null>(null);
  const [busy, setBusy] = useState<"draft" | "regen" | "sent" | "retry" | "chat" | "next" | "skip" | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Poll while building; the service worker takes over (every 30 s) once the panel closes.
  useEffect(() => {
    if (!building) return;
    const t = window.setInterval(async () => {
      try {
        const { lead: next } = await call<{ lead: LeadCard }>(`/api/ext/leads/${lead.kind}/${lead.id}`);
        if (!IN_PROGRESS.includes(next.stage)) {
          await removeBuild(next.kind, next.id);
          setCelebrate(next.stage === "ready");
        }
        onLead(next);
      } catch {
        /* transient; next tick retries */
      }
    }, 3000);
    return () => clearInterval(t);
  }, [building, lead.kind, lead.id, onLead]);

  async function draft(regenerate: boolean) {
    setBusy(regenerate ? "regen" : "draft");
    setError(null);
    try {
      const r = await call<{ text: string; channel: Channel; subject?: string }>(`/api/ext/leads/${lead.kind}/${lead.id}/draft`, {
        body: { channel, regenerate: regenerate || undefined },
      });
      setText(r.text);
      setSubject(r.subject ?? null);
      await copyText(r.text);
      toast("Message copied — paste it in the chat");
    } catch (e) {
      setError(e instanceof ApiError && e.status === 409 ? "There's no demo yet, so there's nothing to send." : (e as Error).message);
    }
    setBusy(null);
  }

  async function copyCurrent() {
    if (!text.trim()) return draft(false);
    try {
      await copyText(text);
      toast("Message copied — paste it in the chat");
    } catch (e) {
      toast((e as Error).message, "error");
    }
  }

  async function markSent() {
    setBusy("sent");
    setError(null);
    try {
      let sent = text;
      if (!sent.trim()) {
        // Sent without copying from here (typed on the phone, say): record the draft as the message.
        sent = (await call<{ text: string }>(`/api/ext/leads/${lead.kind}/${lead.id}/draft`, { body: { channel } })).text;
        setText(sent);
      }
      const r = await call<{ lead: LeadCard }>(`/api/ext/leads/${lead.kind}/${lead.id}/sent`, { body: { text: sent, channel } });
      onLead(r.lead);
      toast(lead.viewedDemo ? "Follow-up marked sent." : "Marked as sent. Follow-up scheduled.");
      onManualSent?.(r.lead);
    } catch (e) {
      setError((e as Error).message);
    }
    setBusy(null);
  }

  async function openChat(ch: DmChannel) {
    setBusy("chat");
    setError(null);
    try {
      const [t] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (t?.id == null) throw new Error("No active tab");
      onDm({ tabId: t.id, kind: lead.kind, id: lead.id });
      const skipped = await startDm(t.id, lead, ch, (x) => (setText(x), copyText(x)), text);
      if (skipped) {
        onLead(skipped);
        toast(`${lead.name} has no Message button. ${skipped.stage === "skipped" ? "Skipped." : "Moving on."}`);
        await onNext(skipped);
      } else toast("Message typed. Check it and press Send. Ledo marks it sent.");
    } catch (e) {
      setError((e as Error).message);
    }
    setBusy(null);
  }

  // Viewed-demo follow-up on an app the card has no one-press for: WhatsApp Web with the text filled in, or the
  // page's Messenger chat (text copied). Opens in this tab, pinned, so the panel keeps the lead for Mark sent.
  // A website lead's Instagram uses the one-press DM on that profile.
  async function openFollowUp() {
    const v = lead.viewer;
    if (!v) return;
    setBusy("chat");
    setError(null);
    try {
      const [t] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (t?.id == null) throw new Error("No active tab");
      let msg = text;
      if (!msg.trim()) {
        msg = (await call<{ text: string }>(`/api/ext/leads/${lead.kind}/${lead.id}/draft`, { body: { channel } })).text;
        setText(msg);
      }
      await copyText(msg);
      onDm({ tabId: t.id, kind: lead.kind, id: lead.id });
      if (channel === "instagram" && lead.kind === "website" && v.instagram) {
        const noButton = await startDm(t.id, { ...lead, url: v.instagram }, "instagram", () => {}, msg);
        toast(noButton ? "Their Instagram has no Message button. Try WhatsApp or Messenger." : "Message typed. Check it and press Send. Ledo marks it sent.");
      } else {
        const url = channel === "whatsapp" && v.whatsapp
          ? `https://web.whatsapp.com/send?phone=${v.whatsapp}&text=${encodeURIComponent(msg)}`
          : channel === "messenger" && v.facebook ? `https://m.me/${fbHandle(v.facebook)}` : null;
        if (!url) throw new Error("No way to reach them on that app. Pick another channel.");
        await chrome.tabs.update(t.id, { url });
        if (channel !== "whatsapp") toast("Message copied. Paste it in Messenger, send it, then Mark sent.");
        else {
          toast("Opening WhatsApp…");
          await tabLoaded(t.id);
          const [res] = await chrome.scripting.executeScript({ target: { tabId: t.id }, func: whatsAppState });
          const state = res?.result as Awaited<ReturnType<typeof whatsAppState>> | undefined;
          if (state === "invalid") {
            const alt = channels.find((c) => c.value !== "whatsapp")?.value as Channel | undefined;
            if (alt) setChannel(alt);
            toast(`${lead.name} isn't on WhatsApp.${alt ? ` Switched to ${alt === "instagram" ? "Instagram" : "Messenger"}: press Open again.` : " Try another way."}`, "error");
          } else if (state === "login") toast("Log in to WhatsApp Web (scan the QR with your phone), then press Open WhatsApp again.", "error");
          else toast("WhatsApp is open with the message typed. Press Send there, then Mark sent.");
        }
      }
    } catch (e) {
      setError((e as Error).message);
    }
    setBusy(null);
  }

  // Facebook: one press comments on their latest post, marks it sent and loads the next Facebook lead (not posting to it).
  async function postComment() {
    setBusy("chat");
    setError(null);
    try {
      const [t] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (t?.id == null) throw new Error("No active tab");
      onDm({ tabId: t.id, kind: lead.kind, id: lead.id });
      const sent = await startComment(t.id, lead, (x) => (setText(x), copyText(x)), text);
      onLead(sent);
      toast(`Commented on ${lead.name}'s latest post. Marked sent.`);
      if (onManualSent) onManualSent(sent);
      else await onNext(sent).catch((e) => toast((e as Error).message, "error"));
    } catch (e) {
      setError((e as Error).message);
    }
    setBusy(null);
  }

  async function skip() {
    setBusy("skip");
    setError(null);
    try {
      const r = await call<{ lead: LeadCard }>(`/api/ext/leads/${lead.kind}/${lead.id}/skip`, { body: { reason: "Couldn't send it" } });
      onLead(r.lead);
      toast("Skipped.");
    } catch (e) {
      setError((e as Error).message);
    }
    setBusy(null);
  }

  async function openNext() {
    setBusy("next");
    setError(null);
    try {
      await onNext(lead);
    } catch (e) {
      setError((e as Error).message);
    }
    setBusy(null);
  }

  async function retry() {
    setBusy("retry");
    setError(null);
    try {
      await onRetry();
    } catch (e) {
      setError((e as Error).message);
    }
    setBusy(null);
  }

  const platform = leadPlatform(lead);
  const sub = lead.kind === "website" ? lead.domain : lead.handle ? `@${lead.handle}` : undefined;
  const followers = fmtFollowers(lead.followers);
  const claimedByOther = lead.claimedBy && lead.claimedBy !== me.user;
  const handoff = lead.status === "handoff";
  const canMessage = !!lead.demoUrl && !building && lead.stage !== "failed" && lead.stage !== "rejected" && lead.stage !== "skipped" && !handoff;
  const contacted = ["contacted", "replied", "closed"].includes(lead.stage);
  const viewer = lead.viewer;
  const chat = dmChannel(lead, channel);
  const comment = canComment(lead, channel);
  // Viewers: WhatsApp / Messenger open with the message; a website lead's Instagram gets the one-press DM.
  const followUpApp = !!viewer && !chat &&
    ((channel === "whatsapp" && !!viewer.whatsapp) || (channel === "messenger" && !!viewer.facebook) || (channel === "instagram" && lead.kind === "website" && !!viewer.instagram));
  const channels = viewer && lead.kind === "website"
    ? CHANNELS.filter((c) => (c.value === "whatsapp" && viewer.whatsapp) || (c.value === "instagram" && viewer.instagram) || (c.value === "messenger" && viewer.facebook))
    : CHANNELS;
  const oneTap = !!chat || comment || followUpApp;

  return (
    <Card className={cx("overflow-hidden", celebrate && "ring-1 ring-accent/40")}>
      <div className="flex items-start gap-3 border-b border-border p-4">
        <Avatar name={lead.name} className="h-10 w-10 text-base" />
        <div className="min-w-0 flex-1">
          <div className="flex items-start justify-between gap-2">
            <div className="truncate font-semibold leading-5">{lead.name}</div>
            <span className="flex shrink-0 items-center gap-1.5">
              {lead.viewedDemo && <ViewedDemo />}
              <StagePill stage={lead.stage} spinning={building} />
            </span>
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-muted">
            <span className="inline-flex items-center gap-1">
              <PlatformIcon kind={platform} className="h-3.5 w-3.5" />
              {sub ?? KIND_LABEL[platform as SourceKind]}
            </span>
            {followers && (
              <span className="inline-flex items-center gap-1">
                <Users className="h-3.5 w-3.5" /> {followers}
              </span>
            )}
            {lead.niche && <span className="rounded bg-surface-3 px-1.5 text-2xs text-muted">{lead.niche}</span>}
          </div>
        </div>
      </div>

      <div className="space-y-3 p-4">
        {claimedByOther && (
          <div className="flex gap-2 rounded-lg border border-tone-amber/30 bg-tone-amber/10 px-3 py-2 text-[13px] text-tone-amber">
            <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" />
            <span>
              <b className="font-semibold">{lead.claimedBy}</b> is messaging this business right now. Pick another lead.
            </span>
          </div>
        )}
        {contacted && lead.contactedBy && (
          <div className="flex items-center gap-2 rounded-lg bg-tone-teal/10 px-3 py-2 text-[13px] text-tone-teal">
            <Send className="h-4 w-4 shrink-0" />
            <span>
              Contacted by {lead.contactedBy}
              {lead.contactedAt && ` · ${new Date(lead.contactedAt).toLocaleDateString()}`}
            </span>
          </div>
        )}
        {lead.stage === "failed" && (
          <div className="space-y-2">
            <ErrorBox>{lead.error ?? "The build failed."}</ErrorBox>
            <Button onClick={retry} loading={busy === "retry"}>
              <RefreshCw className="h-4 w-4" /> Retry
            </Button>
          </div>
        )}
        {lead.stage === "rejected" && lead.error && <ErrorBox>{lead.error}</ErrorBox>}
        {lead.stage === "skipped" && (
          <Button variant="primary" className="w-full" onClick={openNext} loading={busy === "next"} disabled={!!busy}>
            {busy !== "next" && <SkipForward className="h-4 w-4" />} Open Next
          </Button>
        )}

        {viewer && <ViewerGuide viewer={viewer} />}

        {building ? <Stepper lead={lead} /> : lead.demoUrl && !isOfferUrl(lead.demoUrl) && <DemoPreview url={lead.demoUrl} celebrate={celebrate} />}

        {handoff && !claimedByOther && <FormHandoff lead={lead} onLead={onLead} onNext={onNext} />}

        {canMessage && (
          <div className="space-y-2.5 pt-1">
            <div className="flex items-center gap-2">
              <select
                aria-label="Channel"
                className={cx(inputCls, "h-9 flex-1 cursor-pointer py-0")}
                value={channel}
                onChange={(e) => {
                  setChannel(e.target.value as Channel);
                  setText("");
                  setSubject(null);
                }}
              >
                {channels.map((c) => (
                  <option key={c.value} value={c.value}>
                    {c.label}
                  </option>
                ))}
              </select>
              {lead.draftReady && !text && <span className="whitespace-nowrap text-2xs text-accent">● draft ready</span>}
            </div>
            <div className={cx("grid gap-2", oneTap && "grid-cols-2")}>
              {chat && (
                <Button variant="primary" size="lg" loading={busy === "chat"} onClick={() => openChat(chat)} disabled={!!busy}>
                  {busy !== "chat" && <MessageCircle className="h-4 w-4" />} Open chat
                </Button>
              )}
              {followUpApp && (
                <Button variant="primary" size="lg" loading={busy === "chat"} onClick={openFollowUp} disabled={!!busy || !!claimedByOther}>
                  {busy !== "chat" && <MessageCircle className="h-4 w-4" />} {channel === "whatsapp" ? "Open WhatsApp" : channel === "messenger" ? "Open Messenger" : "Open chat"}
                </Button>
              )}
              {comment && (
                <Button variant="primary" size="lg" loading={busy === "chat"} onClick={postComment} disabled={!!busy || !!claimedByOther}>
                  {busy !== "chat" && <MessageSquare className="h-4 w-4" />} {busy === "chat" ? "Commenting…" : "Post comment"}
                </Button>
              )}
              <Button variant={oneTap ? undefined : "primary"} size="lg" loading={busy === "draft"} onClick={copyCurrent} disabled={!!busy}>
                {busy !== "draft" && <Copy className="h-4 w-4" />} Copy message
              </Button>
            </div>
            <div className={cx("grid gap-2", (contacted || lead.kind === "social") && "grid-cols-2")}>
              <Button onClick={markSent} loading={busy === "sent"} disabled={!!busy}>
                {busy !== "sent" && <Send className="h-4 w-4" />} {contacted ? "Mark sent again" : "Mark sent"}
              </Button>
              {contacted ? (
                <Button variant="primary" onClick={openNext} loading={busy === "next"} disabled={!!busy}>
                  {busy !== "next" && <SkipForward className="h-4 w-4" />} Open Next
                </Button>
              ) : (
                // Social leads only: a website form has its own "Can't send it".
                lead.kind === "social" && !lead.viewedDemo && ( // the server won't skip a contacted lead

                  <Button onClick={skip} loading={busy === "skip"} disabled={!!busy}>
                    {busy !== "skip" && <SkipForward className="h-4 w-4" />} Skip
                  </Button>
                )
              )}
            </div>
            {error && <ErrorBox>{error}</ErrorBox>}
            {text && (
              <div className="animate-fade-in space-y-2">
                {subject && (
                  <div className="truncate rounded-lg bg-surface-2 px-3 py-1.5 text-xs text-muted ring-1 ring-border">
                    <span className="text-subtle">Subject:</span> {subject}
                  </div>
                )}
                <div className="relative">
                  <textarea
                    className={cx(inputCls, "min-h-[160px] resize-y pr-10 leading-5")}
                    value={text}
                    onChange={(e) => setText(e.target.value)}
                    aria-label="Message"
                  />
                  <IconButton
                    aria-label="New draft"
                    title="New draft"
                    className="absolute right-1.5 top-1.5 h-7 w-7"
                    onClick={() => draft(true)}
                    disabled={!!busy}
                  >
                    <RefreshCw className={cx("h-3.5 w-3.5", busy === "regen" && "animate-spin")} />
                  </IconButton>
                </div>
                <p className="text-center text-2xs text-subtle">
                  {comment
                    ? "Post comment comments on their latest post and marks it sent. Commented by hand? Mark sent."
                    : chat || (followUpApp && channel === "instagram") ? "Open chat marks it sent when you press Send. Sent another way? Mark sent."
                      : followUpApp ? "Send it there, then come back and press Mark sent." : "Paste and press Send yourself, then mark it sent."}
                </p>
              </div>
            )}
          </div>
        )}
      </div>
    </Card>
  );
}

/**
 * Runs in web.whatsapp.com/send?phone=… (self-contained). WhatsApp Web itself answers whether the number is registered:
 * the chat box opens ("ok"), or it pops "Phone number shared via url is invalid" ("invalid").
 * "login" = the QR screen; "unknown" = no answer within 30 s.
 */
export async function whatsAppState(): Promise<"ok" | "invalid" | "login" | "unknown"> {
  const until = Date.now() + 30_000;
  while (Date.now() < until) {
    const body = document.body?.innerText ?? "";
    if (/phone number shared via url is invalid|isn.?t on whatsapp|not on whatsapp/i.test(body)) return "invalid";
    if (document.querySelector('footer [contenteditable="true"]')) return "ok";
    if (document.querySelector('canvas[aria-label*="scan" i], [data-ref] canvas') || /use whatsapp on your computer|scan to log in|log in with phone number/i.test(body)) return "login";
    await new Promise((r) => setTimeout(r, 500));
  }
  return "unknown";
}

/** "https://facebook.com/oaktree/" -> "oaktree"; profile.php?id=123 -> "123". */
const fbHandle = (url: string) => {
  try {
    const u = new URL(url);
    return u.searchParams.get("id") ?? u.pathname.split("/").filter(Boolean).pop() ?? "";
  } catch {
    return url;
  }
};

/** Why this lead is warm and the best way to reach them: the server's signals, best move first. */
function ViewerGuide({ viewer }: { viewer: NonNullable<LeadCard["viewer"]> }) {
  const [best, ...rest] = viewer.signals;
  return (
    <div className="space-y-2 rounded-lg border border-tone-amber/30 bg-tone-amber/[0.07] p-3 text-[13px]">
      <div className="flex items-center gap-1.5 font-medium text-tone-amber">
        <Flame className="h-4 w-4" /> Warm lead{viewer.place ? `, ${viewer.place}` : ""}
      </div>
      {best && <p className="font-medium text-fg">{best}</p>}
      <ul className="space-y-1 text-muted">
        {rest.map((s) => (
          <li key={s} className="flex gap-1.5">
            <span className="text-subtle">·</span> {s}
          </li>
        ))}
      </ul>
    </div>
  );
}

/* ---------- handoff: a person finishes the contact form ---------- */

const SKIP_REASONS = ["Form is broken", "Site is down", "No form on the site", "Not a real business"];
/** Seconds the "Looks sent" banner waits so a person can cancel a wrong detection. */
const AUTO_SENT_SECONDS = 4;

function FormHandoff({ lead, onLead, onNext }: { lead: LeadCard; onLead: (l: LeadCard) => void; onNext: (from: LeadCard) => Promise<void> }) {
  const toast = useToast();
  const [data, setData] = useState<{ form: ContactForm; values: FormValues } | null>(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState<"load" | "fill" | "sent" | "skip" | "later" | null>("load");
  const [error, setError] = useState<string | null>(null);
  const [skipping, setSkipping] = useState(false);
  const [reason, setReason] = useState("");

  // Claims the lead for this person and fetches the draft.
  const load = async () => {
    setBusy("load");
    setError(null);
    try {
      const r = await call<{ form: ContactForm; values: FormValues }>(`/api/ext/leads/website/${lead.id}/form`, { method: "POST" });
      setData(r);
      setText(r.values.message);
    } catch (e) {
      setError((e as Error).message);
    }
    setBusy(null);
  };
  useEffect(() => void load(), [lead.id]);

  // Fill as soon as the form is loaded. Retried because many forms render late from JS.
  const autoFilled = useRef(false);
  useEffect(() => {
    if (!data || autoFilled.current) return;
    autoFilled.current = true;
    void (async () => {
      for (const wait of [0, 1500, 4000]) {
        await new Promise((r) => setTimeout(r, wait));
        if (await fill(true)) return;
      }
      setError("No contact form on this page. Press Go to form, or open the form yourself (some open from a button), then Fill.");
    })();
  }, [data]);

  // Their Send was pressed and the page looks sent (fill.ts watchFormSent): count down, then Mark sent and open the next form.
  const [autoSent, setAutoSent] = useState<number | null>(null);
  useEffect(() => {
    const on = (m: FormSent) => m?.type === "ledo-form-sent" && m.leadId === lead.id && setAutoSent((s) => s ?? AUTO_SENT_SECONDS);
    chrome.runtime.onMessage.addListener(on);
    return () => chrome.runtime.onMessage.removeListener(on);
  }, [lead.id]);
  useEffect(() => {
    if (autoSent == null) return;
    if (autoSent === 0) return void (setAutoSent(null), markSent());
    const t = setTimeout(() => setAutoSent((s) => (s == null ? s : s - 1)), 1000);
    return () => clearTimeout(t);
  }, [autoSent]);

  async function goToForm() {
    if (!data) return;
    const [t] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (t?.id == null) return;
    await chrome.tabs.update(t.id, { url: data.form.pageUrl });
    await tabLoaded(t.id);
    await fill();
  }

  /** Types the form in and starts watching for their Send. `quiet`: an auto attempt that reports nothing when the form isn't there yet. */
  async function fill(quiet = false): Promise<boolean> {
    if (!data) return false;
    if (!quiet) setBusy("fill");
    setError(null);
    let ok = false;
    try {
      const [t] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (t?.id == null) throw new Error("No active tab");
      const [res] = await chrome.scripting.executeScript({
        target: { tabId: t.id },
        func: fillContactForm,
        args: [data.form, { ...data.values, message: text }],
      });
      const r = res?.result as { filled: number; found: boolean } | undefined;
      if (r?.found) {
        ok = true;
        await chrome.scripting.executeScript({ target: { tabId: t.id }, func: watchFormSent, args: [lead.id, data.form.selector] });
      }
      if (!r?.found) !quiet && setError("No contact form on this page. Press Go to form, or open the form yourself (some open from a button), then Fill again.");
      else if (r.filled === 0) setError("Found the form but filled nothing. Fill it by hand.");
      else toast(`Filled ${r.filled} field${r.filled === 1 ? "" : "s"}. ${data.form.hasCaptcha ? "Solve the captcha, then" : "Check it, then"} press their Send.`);
    } catch (e) {
      if (!quiet) setError(`Can't fill this page: ${(e as Error).message}`);
    }
    if (!quiet) setBusy(null);
    return ok;
  }

  // Every way out of a form opens the next one, so nobody has to go back to the Forms tab.
  const next = (l: LeadCard) => onNext(l).catch((e) => toast((e as Error).message, "error"));

  async function markSent() {
    setBusy("sent");
    setError(null);
    try {
      const r = await call<{ lead: LeadCard }>(`/api/ext/leads/website/${lead.id}/sent`, {
        body: { text, channel: "form", subject: data?.values.subject },
      });
      onLead(r.lead);
      toast("Marked as sent. Opening the next form…");
      void next(r.lead);
    } catch (e) {
      setError((e as Error).message);
    }
    setBusy(null);
  }

  async function skip() {
    setBusy("skip");
    setError(null);
    try {
      const r = await call<{ lead: LeadCard }>(`/api/ext/leads/website/${lead.id}/skip`, { body: { reason: reason.trim() } });
      onLead(r.lead);
      toast("Skipped. Opening the next form…");
      void next(r.lead);
    } catch (e) {
      setError((e as Error).message);
    }
    setBusy(null);
  }

  // Like Insta/FB Skip, but the form stays in Forms: it moves to the back of the line and the next one opens.
  async function later() {
    setBusy("later");
    setError(null);
    try {
      const r = await call<{ lead: LeadCard }>(`/api/ext/leads/website/${lead.id}/skip`, { body: { later: true } });
      toast("Skipped. It's now last in Forms.");
      await onNext(r.lead);
    } catch (e) {
      setError((e as Error).message);
    }
    setBusy(null);
  }

  if (busy === "load") return <Skeleton className="h-40" />;
  if (!data)
    return (
      <div className="space-y-2">
        <ErrorBox>{error ?? "Couldn't load the form."}</ErrorBox>
        <Button onClick={load}>
          <RefreshCw className="h-4 w-4" /> Try again
        </Button>
      </div>
    );

  const captcha = data.form.hasCaptcha;
  return (
    <div className="animate-fade-in space-y-2.5 pt-1">
      <div className="flex gap-2 rounded-lg border border-tone-amber/30 bg-tone-amber/10 px-3 py-2 text-[13px] text-tone-amber">
        <ClipboardPen className="mt-0.5 h-4 w-4 shrink-0" />
        <span>
          {captcha ? `Their form has a ${data.form.captchaType ?? "captcha"}.` : "The bot couldn't send their form."} Ledo fills it in.{" "}
          {captcha ? "Solve the captcha and press" : "Press"} their Send. Ledo marks it sent and opens the next one.
        </span>
      </div>
      {autoSent != null && (
        <div role="status" className="flex items-center gap-2 rounded-lg border border-accent/40 bg-accent/10 px-3 py-2 text-[13px] text-accent">
          <Check className="h-4 w-4 shrink-0" />
          <span className="min-w-0 flex-1">Looks sent. Marking sent in {autoSent}s…</span>
          <Button className="h-7 px-2.5 text-xs" onClick={() => setAutoSent(null)}>
            Not sent
          </Button>
        </div>
      )}
      <div className="grid grid-cols-2 gap-2">
        <Button onClick={goToForm} disabled={!!busy}>
          <ExternalLink className="h-4 w-4" /> Go to form
        </Button>
        <Button variant="primary" onClick={() => fill()} loading={busy === "fill"} disabled={!!busy}>
          {busy !== "fill" && <Wand2 className="h-4 w-4" />} Fill again
        </Button>
      </div>
      {data.values.subject && (
        <div className="truncate rounded-lg bg-surface-2 px-3 py-1.5 text-xs text-muted ring-1 ring-border">
          <span className="text-subtle">Subject:</span> {data.values.subject}
        </div>
      )}
      <textarea className={cx(inputCls, "min-h-[140px] resize-y leading-5")} value={text} onChange={(e) => setText(e.target.value)} aria-label="Message" />
      {error && <ErrorBox>{error}</ErrorBox>}
      <div className="grid grid-cols-2 gap-2">
        <Button onClick={markSent} loading={busy === "sent"} disabled={!!busy || !text.trim()}>
          {busy !== "sent" && <Send className="h-4 w-4" />} Mark sent
        </Button>
        <Button onClick={later} loading={busy === "later"} disabled={!!busy}>
          {busy !== "later" && <SkipForward className="h-4 w-4" />} Skip
        </Button>
      </div>
      {!skipping ? (
        <Button variant="ghost" className="w-full" onClick={() => setSkipping(true)} disabled={!!busy}>
          <SkipForward className="h-4 w-4" /> Can't send it
        </Button>
      ) : (
        <div className="animate-fade-in space-y-2 rounded-lg border border-border bg-surface-2 p-2.5">
          <div className="flex flex-wrap gap-1.5">
            {SKIP_REASONS.map((r) => (
              <button
                key={r}
                type="button"
                onClick={() => setReason(r)}
                className={cx("rounded-md px-2 py-1 text-2xs ring-1", reason === r ? "bg-surface-3 text-fg ring-border-strong" : "text-muted ring-border hover:text-fg")}
              >
                {r}
              </button>
            ))}
          </div>
          <input className={inputCls} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Why? (marks the lead failed)" maxLength={300} />
          <div className="grid grid-cols-2 gap-2">
            <Button variant="ghost" onClick={() => setSkipping(false)} disabled={!!busy}>
              Cancel
            </Button>
            <Button onClick={skip} loading={busy === "skip"} disabled={!!busy || !reason.trim()}>
              Skip lead
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
