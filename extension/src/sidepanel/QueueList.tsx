import { useEffect, useRef, useState } from "react";
import { ChevronRight, Inbox, Play, RefreshCw, Search, Trash2, Users } from "lucide-react";
import { call } from "../api";
import { IN_PROGRESS, type LeadCard } from "../types";
import { Avatar, Button, ErrorBox, IconButton, PlatformIcon, Skeleton, StagePill, cx, fmtFollowers, inputCls, leadPlatform, useToast } from "./ui";

// The platform filter is owned by the parent so "Open Next" can follow it.
export function QueueList({
  tab, platform, setPlatform, onOpen, onAutopilot,
}: {
  tab: "ready" | "mine" | "forms" | "viewed";
  platform: Platform | "";
  setPlatform: (p: Platform | "") => void;
  onOpen: (l: LeadCard) => void;
  /** Queue and Viewed: walk the list lead by lead, starting with this one. */
  onAutopilot?: (first: LeadCard) => void;
}) {
  const [q, setQ] = useState("");
  const platforms = PLATFORMS[tab];
  const [items, setItems] = useState<LeadCard[] | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [counts, setCounts] = useState<Partial<Record<Platform, number>>>({});
  const total = Object.values(counts).reduce((a, b) => a + (b ?? 0), 0);
  const [error, setError] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);
  const [removing, setRemoving] = useState<LeadCard | null>(null);
  const [busy, setBusy] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const toast = useToast();

  const ask = (l: LeadCard) => (setRemoving(l), dialog.current?.showModal());
  const remove = async () => {
    if (!removing) return;
    setBusy(true);
    try {
      await call(`/api/ext/leads/${removing.kind}/${removing.id}`, { method: "DELETE" });
      setItems((xs) => xs?.filter((x) => !(x.kind === removing.kind && x.id === removing.id)) ?? null);
      const p = leadPlatform(removing) as Platform;
      setCounts((c) => (c[p] ? { ...c, [p]: c[p]! - 1 } : c));
      toast(`Removed ${removing.name}`);
      dialog.current?.close();
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    let stale = false;
    const t = window.setTimeout(async () => {
      try {
        const r = await call<{ items: LeadCard[]; note?: string; counts?: Partial<Record<Platform, number>> }>(`/api/ext/queue?tab=${tab}&platform=${platform}&q=${encodeURIComponent(q.trim())}`);
        // Also filtered here, for a server that predates the platform param.
        if (!stale) (setItems(platform ? r.items.filter((l) => leadPlatform(l) === platform) : r.items), setNote(r.note ?? null), setCounts(r.counts ?? {}), setError(null));
      } catch (e) {
        if (!stale) setError((e as Error).message);
      }
    }, q ? 300 : 0);
    return () => void (stale = true, clearTimeout(t));
  }, [tab, q, platform, nonce]);

  // Mine: refresh while something is still building.
  const building = items?.some((l) => IN_PROGRESS.includes(l.stage));
  useEffect(() => {
    if (!building) return;
    const t = window.setInterval(() => setNonce((n) => n + 1), 5000);
    return () => clearInterval(t);
  }, [building]);

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-subtle" />
          <input className={cx(inputCls, "pl-9")} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name, handle, domain" />
        </div>
        <IconButton aria-label="Refresh" title="Refresh" onClick={() => setNonce((n) => n + 1)}>
          <RefreshCw className="h-4 w-4" />
        </IconButton>
      </div>

      {platforms.length > 0 && (
        <div role="radiogroup" aria-label="Platform" className="flex gap-1.5">
          {[{ id: "" as const, label: "All" }, ...platforms].map((p) => (
            <button
              key={p.id}
              role="radio"
              aria-checked={platform === p.id}
              onClick={() => setPlatform(p.id)}
              className={cx(
                "inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-xs ring-1 transition-colors",
                platform === p.id ? "bg-surface-3 text-fg ring-border-strong" : "text-muted ring-border hover:text-fg",
              )}
            >
              {p.id && <PlatformIcon kind={p.id} className="h-3.5 w-3.5" />}
              {p.label}
              <span className="tabular-nums text-subtle">{p.id ? (counts[p.id] ?? 0) : total}</span>
            </button>
          ))}
        </div>
      )}
      {tab === "forms" && counts.website !== undefined && <p className="text-xs text-muted">{counts.website} left</p>}
      {onAutopilot && !!items?.length && (
        <Button variant="primary" className="w-full" onClick={() => onAutopilot(items[0])}>
          <Play className="h-4 w-4" /> {tab === "forms" ? "Start" : "Autopilot"}: work through {items.length === 50 ? "the list" : `all ${items.length}`}
        </Button>
      )}

      {error && <ErrorBox>{error}</ErrorBox>}

      {!items && !error ? (
        <div className="space-y-1.5">
          {Array.from({ length: 6 }, (_, i) => (
            <div key={i} className="flex items-center gap-3 rounded-lg p-2.5">
              <Skeleton className="h-9 w-9 rounded-lg" />
              <div className="flex-1 space-y-2">
                <Skeleton className="h-3 w-3/5" />
                <Skeleton className="h-2.5 w-2/5" />
              </div>
            </div>
          ))}
        </div>
      ) : items?.length === 0 ? (
        <div className="flex animate-fade-in flex-col items-center py-14 text-center">
          <Inbox className="h-6 w-6 text-subtle" />
          <p className="mt-3 text-[13px] text-muted">
            {note ??
              (q
                ? "No matches."
                : tab === "ready"
                  ? "Nothing waiting. Every demo has been sent."
                  : tab === "forms"
                    ? "No contact forms waiting for a person."
                    : tab === "viewed"
                      ? "Nobody new has opened their demo yet. Real views only: scanners and link previews don't count."
                    : "You haven't recreated anything yet.")}
          </p>
        </div>
      ) : (
        <ul className="animate-fade-in divide-y divide-border/60 overflow-hidden rounded-lg border border-border bg-surface">
          {items?.map((l) => {
            const removable = !["contacted", "replied", "closed"].includes(l.stage) && !l.viewedDemo;
            return (
              <li key={`${l.kind}:${l.id}`} className="group/row relative flex items-center">
                <Row lead={l} removable={removable} onClick={() => onOpen(l)} />
                {removable && (
                  // Sits over the stage pill, which hides while the row is hovered.
                  <IconButton
                    aria-label={`Remove ${l.name}`}
                    title="Remove"
                    onClick={() => ask(l)}
                    className="absolute right-9 top-1/2 h-7 w-7 -translate-y-1/2 opacity-0 hover:text-tone-red focus-visible:opacity-100 group-hover/row:opacity-100"
                  >
                    <Trash2 className="h-4 w-4" />
                  </IconButton>
                )}
              </li>
            );
          })}
        </ul>
      )}

      <dialog
        ref={dialog}
        onClose={() => setRemoving(null)}
        className="w-[calc(100%-2rem)] max-w-sm rounded-lg border border-border-strong bg-surface p-4 text-fg shadow-pop backdrop:bg-black/50"
      >
        <p className="text-[14px] font-medium">Remove {removing?.name}?</p>
        <p className="mt-1 text-[13px] text-muted">The lead and its demo record are deleted. This can't be undone.</p>
        <div className="mt-4 flex justify-end gap-2">
          <Button variant="ghost" onClick={() => dialog.current?.close()} disabled={busy}>
            Cancel
          </Button>
          <Button onClick={remove} loading={busy} className="border-tone-red/40 text-tone-red hover:border-tone-red/60">
            Remove
          </Button>
        </div>
      </dialog>
    </div>
  );
}

export type Platform = "instagram" | "facebook" | "website";
const IG = { id: "instagram", label: "Instagram" } as const;
const FB = { id: "facebook", label: "Facebook" } as const;
// Queue is social only, Forms website only: no filter there.
const PLATFORMS: Record<"ready" | "mine" | "forms" | "viewed", { id: Platform; label: string }[]> = {
  ready: [IG, FB],
  viewed: [IG, FB, { id: "website", label: "Website" }],
  mine: [IG, FB, { id: "website", label: "Website" }],
  forms: [],
};

export const ViewedDemo = () => (
  <span title="Really opened their demo: send the follow-up" className="shrink-0 rounded bg-tone-amber/10 px-1.5 text-2xs font-medium text-tone-amber ring-1 ring-tone-amber/25">
    Viewed demo
  </span>
);

function Row({ lead, removable, onClick }: { lead: LeadCard; removable: boolean; onClick: () => void }) {
  const followers = fmtFollowers(lead.followers);
  const sub = lead.kind === "website" ? lead.domain : lead.handle ? `@${lead.handle}` : undefined;
  return (
    <button onClick={onClick} className="group flex min-w-0 flex-1 items-center gap-3 px-3 py-2.5 text-left transition-colors hover:bg-surface-2">
      <div className="relative">
        <Avatar name={lead.name} />
        {lead.draftReady && <span title="Draft ready" className="absolute -right-0.5 -top-0.5 h-2.5 w-2.5 rounded-full bg-accent ring-2 ring-surface" />}
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="truncate text-[13px] font-medium">{lead.name}</span>
          {lead.viewedDemo && <ViewedDemo />}
        </div>
        <div className="flex items-center gap-2 text-2xs text-muted">
          <span className="inline-flex min-w-0 items-center gap-1">
            <PlatformIcon kind={leadPlatform(lead)} className="h-3 w-3 shrink-0" />
            <span className="truncate">{sub}</span>
          </span>
          {followers && (
            <span className="inline-flex shrink-0 items-center gap-1">
              <Users className="h-3 w-3" /> {followers}
            </span>
          )}
          {lead.viewer && lead.viewer.views > 1 && <span className="shrink-0 text-tone-amber">{lead.viewer.views} views</span>}
        </div>
      </div>
      <span className={cx("shrink-0", removable && "group-hover/row:invisible")}>
        <StagePill stage={lead.stage} spinning={IN_PROGRESS.includes(lead.stage)} />
      </span>
      <ChevronRight className="h-4 w-4 shrink-0 text-subtle transition-transform group-hover:translate-x-0.5" />
    </button>
  );
}
