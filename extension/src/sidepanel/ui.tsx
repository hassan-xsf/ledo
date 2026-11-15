import { createContext, useCallback, useContext, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from "react";
import { CheckCircle2, CircleAlert, Globe, Loader2 } from "lucide-react";
import type { Channel, LeadCard, PageKind, Stage } from "../types";

export const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(" ");

/* ---------- buttons ---------- */

type BtnProps = ButtonHTMLAttributes<HTMLButtonElement> & { variant?: "primary" | "secondary" | "ghost"; loading?: boolean; size?: "md" | "lg" };
export function Button({ variant = "secondary", loading, size = "md", className, children, disabled, ...rest }: BtnProps) {
  return (
    <button
      {...rest}
      disabled={disabled || loading}
      className={cx(
        "inline-flex select-none items-center justify-center gap-2 rounded-lg font-medium transition-all duration-150 active:scale-[.98] disabled:pointer-events-none disabled:opacity-50",
        size === "lg" ? "h-11 px-4 text-[14px]" : "h-9 px-3 text-[13px]",
        variant === "primary" && "bg-accent text-accent-fg shadow-[0_0_0_1px_rgb(52_211_153/.4),0_6px_20px_-8px_rgb(52_211_153/.6)] hover:bg-accent/90",
        variant === "secondary" && "border border-border bg-surface-2 text-fg hover:border-border-strong hover:bg-surface-3",
        variant === "ghost" && "text-muted hover:bg-surface-2 hover:text-fg",
        className,
      )}
    >
      {loading && <Loader2 className="h-4 w-4 animate-spin" />}
      {children}
    </button>
  );
}

export function IconButton({ className, ...rest }: ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      {...rest}
      className={cx(
        "inline-flex h-8 w-8 items-center justify-center rounded-md text-muted transition-colors hover:bg-surface-3 hover:text-fg disabled:opacity-40",
        className,
      )}
    />
  );
}

export const Spinner = ({ className }: { className?: string }) => <Loader2 className={cx("animate-spin", className ?? "h-4 w-4")} />;

export const Card = ({ className, children }: { className?: string; children: ReactNode }) => (
  <div className={cx("animate-fade-in rounded-lg border border-border bg-surface shadow-panel", className)}>{children}</div>
);

export const Skeleton = ({ className }: { className?: string }) => (
  <div className={cx("animate-shimmer rounded-md bg-[linear-gradient(90deg,#141415_0%,#232326_50%,#141415_100%)] bg-[length:200%_100%]", className)} />
);

export const Field = ({ label, children, hint }: { label: string; children: ReactNode; hint?: ReactNode }) => (
  <label className="block">
    <span className="mb-1.5 block text-2xs font-medium uppercase tracking-wider text-subtle">{label}</span>
    {children}
    {hint && <span className="mt-1.5 block text-xs text-subtle">{hint}</span>}
  </label>
);

export const inputCls =
  "w-full rounded-lg border border-border bg-surface-2 px-3 py-2 text-[13px] text-fg placeholder:text-subtle outline-none transition-colors focus:border-accent/60 focus:bg-surface-3";

export const ErrorBox = ({ children }: { children: ReactNode }) => (
  <div className="flex animate-fade-in gap-2 rounded-lg border border-tone-red/30 bg-tone-red/10 px-3 py-2 text-[13px] text-tone-red">
    <CircleAlert className="mt-0.5 h-4 w-4 shrink-0" />
    <div className="min-w-0 break-words">{children}</div>
  </div>
);

export function Switch({ on, onChange, label }: { on: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button
      role="switch"
      aria-checked={on}
      aria-label={label}
      title={on ? "Ledo is on" : "Ledo is off"}
      onClick={() => onChange(!on)}
      className={cx("relative h-5 w-9 shrink-0 rounded-full transition-colors duration-200", on ? "bg-accent" : "bg-surface-3 ring-1 ring-border-strong")}
    >
      <span className={cx("absolute top-0.5 h-4 w-4 rounded-full shadow transition-all duration-200", on ? "left-[18px] bg-accent-fg" : "left-0.5 bg-muted")} />
    </button>
  );
}

/* ---------- platform + stage ---------- */

export function InstagramIcon({ className = "h-4 w-4" }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" className={className}>
      <rect x="3" y="3" width="18" height="18" rx="5" />
      <circle cx="12" cy="12" r="4" />
      <circle cx="17.5" cy="6.5" r="0.6" fill="currentColor" />
    </svg>
  );
}
export function FacebookIcon({ className = "h-4 w-4" }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className}>
      <path d="M15 3h-2a4 4 0 0 0-4 4v3H7v4h2v7h4v-7h3l1-4h-4V7a1 1 0 0 1 1-1h2z" />
    </svg>
  );
}

export function PlatformIcon({ kind, className }: { kind: PageKind | "social" | undefined; className?: string }) {
  if (kind === "instagram") return <InstagramIcon className={className} />;
  if (kind === "facebook") return <FacebookIcon className={className} />;
  return <Globe className={className ?? "h-4 w-4"} />;
}

export const leadPlatform = (l: LeadCard): PageKind => (l.kind === "website" ? "website" : (l.platform ?? "instagram"));

const STAGE_TONE: Record<Stage, string> = {
  queued: "text-tone-neutral bg-tone-neutral/10 ring-tone-neutral/25",
  reading: "text-tone-sky bg-tone-sky/10 ring-tone-sky/25",
  building: "text-tone-indigo bg-tone-indigo/10 ring-tone-indigo/25",
  drafting: "text-tone-violet bg-tone-violet/10 ring-tone-violet/25",
  ready: "text-accent bg-accent/10 ring-accent/30",
  contacted: "text-tone-teal bg-tone-teal/10 ring-tone-teal/25",
  replied: "text-tone-amber bg-tone-amber/10 ring-tone-amber/25",
  closed: "text-tone-green bg-tone-green/10 ring-tone-green/25",
  failed: "text-tone-red bg-tone-red/10 ring-tone-red/25",
  rejected: "text-tone-rose bg-tone-rose/10 ring-tone-rose/25",
  skipped: "text-tone-neutral bg-tone-neutral/10 ring-tone-neutral/25",
};

export function StagePill({ stage, spinning }: { stage: Stage; spinning?: boolean }) {
  return (
    <span className={cx("inline-flex h-5 items-center gap-1 rounded-full px-2 text-2xs font-medium capitalize ring-1 ring-inset", STAGE_TONE[stage] ?? STAGE_TONE.queued)}>
      {spinning && <Loader2 className="h-3 w-3 animate-spin" />}
      {stage}
    </span>
  );
}

export const Avatar = ({ name, className }: { name: string; className?: string }) => (
  <div
    className={cx(
      "flex shrink-0 items-center justify-center rounded-lg bg-gradient-to-br from-surface-3 to-surface-2 font-semibold uppercase text-fg ring-1 ring-border-strong",
      className ?? "h-9 w-9 text-sm",
    )}
  >
    {(name.replace(/^@/, "").trim()[0] ?? "?").toUpperCase()}
  </div>
);

/* ---------- helpers ---------- */

export function fmtFollowers(n: number | null | undefined) {
  if (n == null) return null;
  const f = (x: number) => x.toFixed(x < 100 ? 1 : 0).replace(/\.0$/, "");
  return n >= 1e6 ? `${f(n / 1e6)}M` : n >= 1e3 ? `${f(n / 1e3)}K` : String(n);
}

export const CHANNELS: { value: Channel; label: string }[] = [
  { value: "instagram", label: "Instagram DM" },
  { value: "messenger", label: "Messenger" },
  { value: "whatsapp", label: "WhatsApp" },
  { value: "email", label: "Email" },
];

export function defaultChannel(l: LeadCard): Channel {
  if (CHANNELS.some((c) => c.value === l.channel)) return l.channel as Channel;
  return l.platform === "facebook" ? "messenger" : l.platform === "instagram" ? "instagram" : "email";
}

export async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.cssText = "position:fixed;opacity:0;pointer-events:none";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    ta.remove();
    if (!ok) throw new Error("Couldn't copy to the clipboard");
  }
}

export const openTab = (url: string) => chrome.tabs.create({ url });

/* ---------- toasts ---------- */

type Toast = { id: number; text: string; tone: "ok" | "error" };
const ToastCtx = createContext<(text: string, tone?: Toast["tone"]) => void>(() => {});
export const useToast = () => useContext(ToastCtx);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toast, setToast] = useState<Toast | null>(null);
  const timer = useRef<number>(undefined);
  const show = useCallback((text: string, tone: Toast["tone"] = "ok") => {
    clearTimeout(timer.current);
    setToast({ id: Date.now(), text, tone });
    timer.current = window.setTimeout(() => setToast(null), 2800);
  }, []);
  return (
    <ToastCtx.Provider value={show}>
      {children}
      <div className="pointer-events-none fixed inset-x-0 bottom-3 z-50 flex justify-center px-3">
        {toast && (
          <div
            key={toast.id}
            role="status"
            className="pointer-events-auto flex max-w-full animate-fade-in items-center gap-2 rounded-lg border border-border-strong bg-surface-3/95 px-3 py-2 text-[13px] text-fg shadow-pop backdrop-blur"
          >
            {toast.tone === "ok" ? <CheckCircle2 className="h-4 w-4 shrink-0 text-accent" /> : <CircleAlert className="h-4 w-4 shrink-0 text-tone-red" />}
            <span className="min-w-0">{toast.text}</span>
          </div>
        )}
      </div>
    </ToastCtx.Provider>
  );
}
