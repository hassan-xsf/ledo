import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { BarChart3, ClipboardPen, Ellipsis, Eye, Inbox, LogOut, Power, ShieldOff, Sparkles, Square, UserRound, Wifi } from "lucide-react";
import { ApiError, call, login } from "../api";
import { getStore, setStore } from "../storage";
import { canComment, dmChannel, startDm, type LeadUpdate } from "../dm";
import type { LeadCard, Me, Store } from "../types";
import { Button, ErrorBox, Field, IconButton, Skeleton, Switch, copyText, cx, inputCls, leadPlatform, useToast } from "./ui";
import { ThisPage, type Pinned } from "./ThisPage";
import { QueueList, type Platform } from "./QueueList";
import { Stats } from "./Stats";

/** Live view of chrome.storage.local. */
function useStore() {
  const [store, setState] = useState<Store | null>(null);
  useEffect(() => {
    const load = () => getStore().then(setState);
    load();
    chrome.storage.onChanged.addListener(load);
    return () => chrome.storage.onChanged.removeListener(load);
  }, []);
  return store;
}

export function App() {
  const store = useStore();
  if (!store) return null;
  if (!store.auth) return <SignIn defaultUrl={store.serverUrl ?? "https://ledo.kyne.dev"} />;
  const on = store.on !== false;
  return (
    <div className="flex min-h-screen flex-col">
      <Header user={store.auth.user} role={store.auth.role} on={on} />
      {!on ? <OffState /> : store.disabled ? <DisabledState /> : <Main />}
    </div>
  );
}

/* ---------- sign in ---------- */

function Wordmark({ big }: { big?: boolean }) {
  return (
    <div className="flex items-center gap-2">
      <div className={cx("flex items-center justify-center rounded-md bg-accent font-black text-accent-fg", big ? "h-9 w-9 text-lg" : "h-6 w-6 text-[13px]")}>L</div>
      <span className={cx("font-semibold tracking-tight", big ? "text-xl" : "text-[15px]")}>Ledo</span>
    </div>
  );
}

function SignIn({ defaultUrl }: { defaultUrl: string }) {
  const [serverUrl, setServerUrl] = useState(defaultUrl);
  const [user, setUser] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await login(serverUrl, user.trim(), password);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setBusy(false);
    }
  }

  return (
    <div className="flex min-h-screen flex-col justify-center bg-[radial-gradient(ellipse_at_top,rgb(52_211_153/.10),transparent_60%)] px-5 py-10">
      <div className="mx-auto w-full max-w-[340px] animate-fade-in">
        <Wordmark big />
        <h1 className="mt-6 text-lg font-semibold">Sign in</h1>
        <p className="mt-1 text-[13px] text-muted">Use your Ledo team login.</p>
        <form onSubmit={submit} className="mt-6 space-y-4">
          <Field label="Server">
            <input className={inputCls} value={serverUrl} onChange={(e) => setServerUrl(e.target.value)} placeholder="https://ledo.kyne.dev" spellCheck={false} />
          </Field>
          <Field label="Username">
            <input className={inputCls} value={user} onChange={(e) => setUser(e.target.value)} autoFocus autoComplete="username" required />
          </Field>
          <Field label="Password">
            <input className={inputCls} type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required />
          </Field>
          {error && <ErrorBox>{error}</ErrorBox>}
          <Button type="submit" variant="primary" size="lg" loading={busy} className="w-full">
            Sign in
          </Button>
        </form>
      </div>
    </div>
  );
}

/* ---------- header ---------- */

function Header({ user, role, on }: { user: string; role: string; on: boolean }) {
  const [menu, setMenu] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!menu) return;
    const close = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setMenu(false);
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [menu]);

  return (
    <header className="sticky top-0 z-30 flex h-12 items-center gap-2 border-b border-border bg-bg/85 px-3 backdrop-blur">
      <Wordmark />
      <div className="ml-auto flex min-w-0 items-center gap-2">
        <span className="hidden min-w-0 truncate text-xs text-muted min-[340px]:block">{user}</span>
        <Switch on={on} onChange={(v) => setStore({ on: v })} label="Ledo mode" />
        <div className="relative" ref={ref}>
          <IconButton aria-label="Menu" onClick={() => setMenu((m) => !m)}>
            <Ellipsis className="h-4 w-4" />
          </IconButton>
          {menu && (
            <div className="absolute right-0 top-9 w-48 animate-fade-in rounded-lg bg-surface-2 p-1 shadow-pop">
              <div className="flex items-center gap-2 px-2.5 py-2 text-xs text-muted">
                <UserRound className="h-3.5 w-3.5" />
                <span className="truncate">{user}</span>
                <span className="ml-auto rounded bg-surface-3 px-1.5 text-2xs capitalize">{role}</span>
              </div>
              <div className="my-1 h-px bg-border" />
              <button
                onClick={() => chrome.storage.local.remove(["auth", "builds", "disabled"])}
                className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-[13px] text-fg hover:bg-surface-3"
              >
                <LogOut className="h-4 w-4 text-muted" /> Sign out
              </button>
            </div>
          )}
        </div>
      </div>
    </header>
  );
}

/* ---------- off / disabled ---------- */

function CalmState({ icon, title, body, action }: { icon: ReactNode; title: string; body: string; action: ReactNode }) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center px-6 py-16 text-center animate-fade-in">
      <div className="flex h-12 w-12 items-center justify-center rounded-full bg-surface-2 ring-1 ring-border-strong">{icon}</div>
      <h2 className="mt-4 text-[15px] font-semibold">{title}</h2>
      <p className="mt-1 max-w-[260px] text-[13px] text-muted">{body}</p>
      <div className="mt-5">{action}</div>
    </div>
  );
}

const OffState = () => (
  <CalmState
    icon={<Power className="h-5 w-5 text-muted" />}
    title="Ledo is off"
    body="It isn't reading pages or talking to the server. Turn it on when you're prospecting."
    action={
      <Button variant="primary" onClick={() => setStore({ on: true })}>
        <Power className="h-4 w-4" /> Turn on
      </Button>
    }
  />
);

function DisabledState() {
  const [busy, setBusy] = useState(false);
  async function check() {
    setBusy(true);
    try {
      const me = await call<Me>("/api/ext/me");
      if (me.enabled) await setStore({ disabled: false });
    } catch {
      /* stays disabled */
    }
    setBusy(false);
  }
  return (
    <CalmState
      icon={<ShieldOff className="h-5 w-5 text-tone-amber" />}
      title="Turned off by admin"
      body="An admin switched the extension off for the team in Ledo Settings."
      action={
        <Button onClick={check} loading={busy}>
          Check again
        </Button>
      }
    />
  );
}

/* ---------- signed-in main ---------- */

type Tab = "page" | "queue" | "viewed" | "forms" | "mine" | "stats";
type Autopilot = { tab: "ready" | "viewed"; sent: number };
/** Sends per autopilot run before it makes you pause: bursts of DMs to strangers are what trips Instagram's limits. */
const AUTOPILOT_BREAK = 25;
const TABS: { id: Tab; label: string; icon: ReactNode }[] = [
  { id: "page", label: "This page", icon: <Sparkles className="h-[18px] w-[18px]" /> },
  { id: "queue", label: "Queue", icon: <Inbox className="h-[18px] w-[18px]" /> },
  { id: "viewed", label: "Viewed", icon: <Eye className="h-[18px] w-[18px]" /> },
  { id: "forms", label: "Forms", icon: <ClipboardPen className="h-[18px] w-[18px]" /> },
  { id: "mine", label: "Mine", icon: <UserRound className="h-[18px] w-[18px]" /> },
  { id: "stats", label: "Stats", icon: <BarChart3 className="h-[18px] w-[18px]" /> },
];

function Main() {
  const [me, setMe] = useState<Me | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("page");
  const [platforms, setPlatforms] = useState<Record<"ready" | "mine" | "forms" | "viewed", Platform | "">>({ ready: "", mine: "", forms: "", viewed: "" });
  const toast = useToast();
  // Autopilot: after each send, the next lead of that tab opens by itself. A person still presses every Send.
  const [auto, setAuto] = useState<Autopilot | null>(null);
  const autoRef = useRef<Autopilot | null>(null);
  autoRef.current = auto;

  const loadMe = useCallback(async () => {
    setError(null);
    try {
      const m = await call<Me>("/api/ext/me");
      if (!m.enabled) return void (await setStore({ disabled: true }));
      setMe(m);
    } catch (e) {
      if (!(e instanceof ApiError && (e.status === 401 || e.code === "extension_disabled"))) setError(e instanceof Error ? e.message : String(e));
    }
  }, []);
  useEffect(() => void loadMe(), [loadMe]);

  async function goTo(url: string) {
    const [t] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (t?.id != null) await chrome.tabs.update(t.id, { url });
    else await chrome.tabs.create({ url });
    setTab("page");
  }

  // Instagram / Facebook DM leads: open the chat with the draft typed in; the person presses Send.
  // `dm` pins the lead to that tab, so This page keeps showing it inside the chat.
  const [dm, setDm] = useState<Pinned | null>(null);
  async function openLead(l: LeadCard) {
    const ch = l.stage === "ready" ? dmChannel(l) : null;
    if (!ch) {
      // Facebook: just open their page; This page's Post comment button does the commenting (one press = one comment).
      await goTo(l.contactForm?.pageUrl ?? l.url);
      if (canComment(l)) {
        const [t] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (t?.id != null) setDm({ tabId: t.id, kind: l.kind, id: l.id });
      }
      return;
    }
    const [t] = await chrome.tabs.query({ active: true, currentWindow: true });
    const tabId = t?.id ?? (await chrome.tabs.create({ url: "about:blank" })).id!;
    setDm({ tabId, kind: l.kind, id: l.id });
    setTab("page");
    try {
      toast(`Opening ${l.name}'s chat…`);
      const skipped = await startDm(tabId, l, ch, copyText);
      if (skipped) {
        toast(`${l.name} has no Message button. ${skipped.stage === "skipped" ? "Skipped." : "Moving on."}`);
        return await openNext(skipped);
      }
      toast("Message typed. Check it and press Send. Ledo marks it sent.");
    } catch (e) {
      toast((e as Error).message, "error");
    }
  }

  // After Mark sent: jump straight to the first lead still waiting in the Queue.
  // A website lead was a form: the next one comes from Forms. Social leads follow the Queue platform filter.
  // Autopilot stays on its own tab and filter.
  async function openNext(from: LeadCard) {
    const a = autoRef.current;
    const forms = !a && from.kind === "website" && !from.viewer;
    const qt = a ? a.tab : forms ? "forms" : from.viewedDemo || from.viewer ? "viewed" : "ready"; // a viewed-demo follow-up moves on to the next one
    const p = a ? platforms[a.tab] : forms ? "" : from.platform === "facebook" && qt === "ready" ? "facebook" : platforms[qt]; // Facebook comments run lead to lead
    const { items } = await call<{ items: LeadCard[] }>(`/api/ext/queue?tab=${qt}&platform=${p}`);
    // Also filtered here, for a server that predates the platform param.
    const next = items.find((l) => !(l.kind === from.kind && l.id === from.id) && (!p || leadPlatform(l) === p));
    if (!next) {
      if (a) setAuto(null);
      return toast(forms ? "No contact forms left." : p ? `No ${p} leads left in the Queue.` : a ? `Autopilot done: ${a.sent} sent, nothing left.` : "Queue is empty. Nothing left to send.");
    }
    await openLead(next);
  }

  function startAutopilot(tab: Autopilot["tab"], first: LeadCard) {
    setAuto({ tab, sent: 0 });
    autoRef.current = { tab, sent: 0 };
    toast("Autopilot on. Check each message and press Send; the next lead opens by itself.");
    void openLead(first);
  }

  // A send was recorded (one-press DM detected it, or Mark sent): count it, pause like a person would, open the next lead.
  async function autoSent(lead: LeadCard) {
    const a = autoRef.current;
    if (!a) return;
    const sent = a.sent + 1;
    setAuto({ ...a, sent });
    autoRef.current = { ...a, sent };
    if (sent >= AUTOPILOT_BREAK) {
      setAuto(null);
      return toast(`${sent} sent. Autopilot paused: Instagram flags fast runs of DMs to strangers. Take a break, then start again.`);
    }
    await new Promise((r) => setTimeout(r, 4000 + Math.random() * 5000));
    if (autoRef.current) await openNext(lead).catch((e) => toast((e as Error).message, "error"));
  }
  useEffect(() => {
    const on = (m: LeadUpdate) => m?.type === "ledo-lead" && autoRef.current && void autoSent(m.lead);
    chrome.runtime.onMessage.addListener(on);
    return () => chrome.runtime.onMessage.removeListener(on);
  });

  if (error)
    return (
      <CalmState icon={<Wifi className="h-5 w-5 text-tone-red" />} title="Can't load Ledo" body={error} action={<Button onClick={loadMe}>Try again</Button>} />
    );

  return (
    <>
      <nav role="tablist" aria-label="Sections" className="sticky top-12 z-20 flex overflow-x-auto border-b border-border bg-bg/85 px-1.5 backdrop-blur">
        {TABS.map((t) => (
          <button
            key={t.id}
            role="tab"
            aria-selected={tab === t.id}
            aria-label={t.label}
            title={t.label}
            onClick={() => setTab(t.id)}
            className={cx(
              "relative flex h-10 min-w-11 flex-1 items-center justify-center transition-colors",
              "after:absolute after:inset-x-2 after:bottom-0 after:h-0.5 after:rounded-full after:transition-colors",
              tab === t.id ? "text-accent after:bg-accent" : "text-subtle after:bg-transparent hover:text-fg",
            )}
          >
            <span className={cx("flex h-8 w-8 items-center justify-center rounded-md transition-colors", tab === t.id ? "bg-accent/10" : "hover:bg-surface-2")}>{t.icon}</span>
          </button>
        ))}
      </nav>
      {auto && (
        <div className="sticky top-[88px] z-20 flex items-center gap-2 border-b border-accent/30 bg-accent/10 px-3 py-2 text-[13px] text-accent">
          <span className="h-2 w-2 animate-pulse rounded-full bg-accent" />
          <span className="min-w-0 flex-1 truncate">
            Autopilot · {auto.tab === "viewed" ? "Viewed" : "Queue"} · {auto.sent} sent
          </span>
          <Button className="h-7 px-2.5 text-xs" onClick={() => (setAuto(null), toast(`Autopilot stopped after ${auto.sent} sent.`))}>
            <Square className="h-3.5 w-3.5" /> Stop
          </Button>
        </div>
      )}
      <main className="flex-1 p-3">
        {!me ? (
          <div className="space-y-3">
            <Skeleton className="h-16" />
            <Skeleton className="h-40" />
          </div>
        ) : (
          <>
            {/* Kept mounted so a half-edited draft survives a tab switch. */}
            <div className={tab === "page" ? "" : "hidden"}>
              <ThisPage me={me} dm={dm} onDm={setDm} onNext={openNext} onManualSent={auto ? autoSent : undefined} />
            </div>
            {/* Forms: open the contact page itself; This page then shows the Fill / Mark sent card. */}
            {tab === "stats" && <Stats />}
            {tab !== "page" && tab !== "stats" &&
              (() => {
                const t = tab === "queue" ? "ready" : tab;
                return (
                  <QueueList
                    key={tab}
                    tab={t}
                    platform={platforms[t]}
                    setPlatform={(p) => setPlatforms((s) => ({ ...s, [t]: p }))}
                    onOpen={openLead}
                    // Forms chain by themselves (each send or skip opens the next), so Start just opens the first.
                    onAutopilot={t === "forms" ? openLead : (t === "ready" || t === "viewed") && !auto ? (first) => startAutopilot(t, first) : undefined}
                  />
                );
              })()}
          </>
        )}
      </main>
    </>
  );
}
