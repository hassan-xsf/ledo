import { useEffect, useRef, useState } from "react";
import { ChevronRight, Inbox, RefreshCw, Search, Trash2, Users } from "lucide-react";
import { call } from "../api";
import { IN_PROGRESS, type LeadCard } from "../types";
import { Avatar, Button, ErrorBox, IconButton, PlatformIcon, Skeleton, StagePill, cx, fmtFollowers, inputCls, leadPlatform, useToast } from "./ui";

export function QueueList({ tab, onOpen }: { tab: "ready" | "mine" | "forms"; onOpen: (l: LeadCard) => void }) {
  const [q, setQ] = useState("");
  const [items, setItems] = useState<LeadCard[] | null>(null);
  const [note, setNote] = useState<string | null>(null);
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
        const r = await call<{ items: LeadCard[]; note?: string }>(`/api/ext/queue?tab=${tab}&q=${encodeURIComponent(q.trim())}`);
        if (!stale) (setItems(r.items), setNote(r.note ?? null), setError(null));
      } catch (e) {
        if (!stale) setError((e as Error).message);
      }
    }, q ? 300 : 0);
    return () => void (stale = true, clearTimeout(t));
  }, [tab, q, nonce]);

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
                    : "You haven't recreated anything yet.")}
          </p>
        </div>
      ) : (
        <ul className="animate-fade-in divide-y divide-border/60 overflow-hidden rounded-lg border border-border bg-surface">
          {items?.map((l) => (
            <li key={`${l.kind}:${l.id}`} className="flex items-center">
              <Row lead={l} onClick={() => onOpen(l)} />
              {tab === "mine" && !["contacted", "replied", "closed"].includes(l.stage) && (
                <IconButton aria-label={`Remove ${l.name}`} title="Remove" onClick={() => ask(l)} className="mr-1.5 shrink-0 hover:text-tone-red">
                  <Trash2 className="h-4 w-4" />
                </IconButton>
              )}
            </li>
          ))}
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

function Row({ lead, onClick }: { lead: LeadCard; onClick: () => void }) {
  const followers = fmtFollowers(lead.followers);
  const sub = lead.kind === "website" ? lead.domain : lead.handle ? `@${lead.handle}` : undefined;
  return (
    <button onClick={onClick} className="group flex min-w-0 flex-1 items-center gap-3 px-3 py-2.5 text-left transition-colors hover:bg-surface-2">
      <div className="relative">
        <Avatar name={lead.name} />
        {lead.draftReady && <span title="Draft ready" className="absolute -right-0.5 -top-0.5 h-2.5 w-2.5 rounded-full bg-accent ring-2 ring-surface" />}
      </div>
      <div className="min-w-0 flex-1">
        <div className="truncate text-[13px] font-medium">{lead.name}</div>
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
        </div>
      </div>
      <StagePill stage={lead.stage} spinning={IN_PROGRESS.includes(lead.stage)} />
      <ChevronRight className="h-4 w-4 shrink-0 text-subtle transition-transform group-hover:translate-x-0.5" />
    </button>
  );
}
