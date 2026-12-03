"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useActionState, useEffect, useMemo, useRef, useState, useTransition } from "react";
import { ArrowDown, ArrowUp, ArrowUpDown, Check, Pause, Play, RotateCcw, Trash, Trophy, X } from "lucide-react";
import { cn } from "@/components/cn";
import { hostOf } from "@/components/format";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/input";
import { FormMessage } from "@/components/ui/action-form";
import { Dialog } from "@/components/ui/dialog";
import { RelativeTime } from "@/components/ui/relative-time";
import { StatusPill } from "@/components/ui/status-pill";
import { AttemptsCell, ContactCell, DomainLink } from "@/components/leads/lead-cells";
import { bulkLeadAction } from "@/app/actions/leads";
import type { LeadRow, LeadSort } from "@/lib/queries/leads";

type SortState = { sort: LeadSort; dir: "asc" | "desc" };

function SortHeader({
  label,
  sortKey,
  current,
  baseParams,
  className,
}: {
  label: string;
  sortKey: LeadSort;
  current: SortState;
  baseParams: Record<string, string | undefined>;
  className?: string;
}) {
  const active = current.sort === sortKey;
  const nextDir = active && current.dir === "desc" ? "asc" : "desc";
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(baseParams)) if (v && k !== "sort" && k !== "dir") qs.set(k, v);
  if (!(sortKey === "updated" && nextDir === "desc")) {
    qs.set("sort", sortKey);
    if (nextDir === "asc") qs.set("dir", "asc");
  }
  const Icon = active ? (current.dir === "asc" ? ArrowUp : ArrowDown) : ArrowUpDown;
  return (
    <th className={className} aria-sort={active ? (current.dir === "asc" ? "ascending" : "descending") : undefined}>
      <Link href={`/leads${qs.size ? `?${qs}` : ""}`} className={cn("inline-flex items-center gap-1 hover:text-fg", active && "text-fg")}>
        {label}
        <Icon className={cn("size-3", !active && "opacity-40")} />
      </Link>
    </th>
  );
}

const BULK: { action: string; label: string; icon: typeof Check; variant?: "danger" }[] = [
  { action: "retry", label: "Retry", icon: RotateCcw },
  { action: "pause", label: "Pause", icon: Pause },
  { action: "resume", label: "Resume", icon: Play },
  { action: "won", label: "Mark won", icon: Trophy },
  { action: "lost", label: "Mark lost", icon: X },
  { action: "delete", label: "Delete", icon: Trash, variant: "danger" },
];

export function LeadsTable({
  rows,
  sort,
  baseParams,
  showDemo = true,
}: {
  rows: LeadRow[];
  sort: SortState;
  baseParams: Record<string, string | undefined>;
  /** Off in products mode: no demo sites are built. */
  showDemo?: boolean;
}) {
  const router = useRouter();
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [state, dispatch, pending] = useActionState(bulkLeadAction, null);
  const [, startTransition] = useTransition();
  const [showMsg, setShowMsg] = useState(false);

  const ids = useMemo(() => rows.map((r) => r.id), [rows]);
  // Drop selections that are no longer on the page (after delete / filter change).
  useEffect(() => {
    setSelected((prev) => new Set([...prev].filter((id) => ids.includes(id))));
  }, [ids]);
  useEffect(() => {
    if (!state) return;
    setShowMsg(true);
    if (state.ok) setSelected(new Set());
    const t = setTimeout(() => setShowMsg(false), 6000);
    return () => clearTimeout(t);
  }, [state]);

  const allChecked = rows.length > 0 && selected.size === rows.length;
  const toggle = (id: number) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const deleteRef = useRef<HTMLDialogElement>(null);
  const runBulk = (action: string, confirmed = false) => {
    if (selected.size === 0) return;
    if (action === "delete" && !confirmed) {
      deleteRef.current?.showModal();
      return;
    }
    const fd = new FormData();
    fd.set("action", action);
    fd.set("ids", [...selected].join(","));
    startTransition(() => dispatch(fd));
  };

  return (
    <div>
      <div className="max-h-[calc(100vh/var(--zoom)_-_15rem)] min-h-40 overflow-auto">
        <table className="table-base min-w-[960px]">
          <thead>
            <tr>
              <th className="w-9 !pr-0">
                <Checkbox
                  aria-label="Select all on this page"
                  checked={allChecked}
                  ref={(el) => {
                    if (el) el.indeterminate = selected.size > 0 && !allChecked;
                  }}
                  onChange={() => setSelected(allChecked ? new Set() : new Set(ids))}
                />
              </th>
              <SortHeader label="Business" sortKey="name" current={sort} baseParams={baseParams} />
              <SortHeader label="Campaign" sortKey="campaign" current={sort} baseParams={baseParams} />
              <SortHeader label="Status" sortKey="status" current={sort} baseParams={baseParams} />
              <th>Contact</th>
              {showDemo ? <th>Demo</th> : null}
              <th>Method</th>
              <SortHeader label="Attempts" sortKey="attempts" current={sort} baseParams={baseParams} />
              <SortHeader label="Updated" sortKey="updated" current={sort} baseParams={baseParams} className="text-right" />
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const isSel = selected.has(r.id);
              return (
                <tr
                  key={r.id}
                  className={cn("cursor-pointer", isSel && "bg-accent/[0.06] hover:bg-accent/10")}
                  onClick={(e) => {
                    const target = e.target as HTMLElement;
                    if (target.closest("a,button,input,label")) return;
                    if (e.metaKey || e.ctrlKey) window.open(`/leads/${r.id}`, "_blank");
                    else router.push(`/leads/${r.id}`);
                  }}
                >
                  <td className="!pr-0">
                    <Checkbox aria-label={`Select ${r.businessName}`} checked={isSel} onChange={() => toggle(r.id)} />
                  </td>
                  <td className="max-w-[210px]">
                    <Link href={`/leads/${r.id}`} className="block truncate text-[13px] font-medium text-fg hover:underline">
                      {r.businessName}
                    </Link>
                    <DomainLink url={r.websiteUrl} domain={r.domain} />
                  </td>
                  <td className="max-w-[140px]">
                    {r.campaignName ? (
                      <span className="block truncate text-xs text-muted" title={r.campaignName}>
                        {r.campaignName}
                      </span>
                    ) : (
                      <span className="text-xs text-subtle">{r.niche ?? "Imported"}</span>
                    )}
                  </td>
                  <td>
                    <StatusPill status={r.status} />
                  </td>
                  <td className="max-w-[210px]">
                    <ContactCell
                      primaryEmail={r.primaryEmail}
                      emailCount={r.emailCount}
                      hasForm={r.hasForm}
                      hasCaptcha={r.hasCaptcha}
                    />
                  </td>
                  {showDemo ? <td className="max-w-[170px]">
                    {r.demoUrl ? (
                      <a
                        href={r.demoUrl}
                        target="_blank"
                        rel="noreferrer noopener"
                        className="block truncate font-mono text-xs text-tone-teal hover:underline"
                        title={r.demoUrl}
                      >
                        {hostOf(r.demoUrl)}
                      </a>
                    ) : (
                      <span className="text-xs text-subtle">—</span>
                    )}
                  </td> : null}
                  <td>
                    {r.contactMethod ? (
                      <span className="text-xs capitalize text-muted">{r.contactMethod}</span>
                    ) : (
                      <span className="text-xs text-subtle">—</span>
                    )}
                  </td>
                  <td>
                    <AttemptsCell attempts={r.attempts} lastError={r.lastError} failedStage={r.failedStage} />
                  </td>
                  <td className="text-right text-xs text-muted">
                    <RelativeTime value={r.updatedAt} />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {(selected.size > 0 || (showMsg && state)) && (
        <div className="sticky bottom-0 z-20 flex flex-wrap items-center gap-2 border-t border-border-strong bg-surface-2/95 px-4 py-2 backdrop-blur">
          {selected.size > 0 ? (
            <>
              <span className="num mr-1 text-xs text-fg">{selected.size} selected</span>
              {BULK.map(({ action, label, icon: Icon, variant }) => (
                <Button key={action} size="xs" variant={variant ?? "secondary"} disabled={pending} onClick={() => runBulk(action)}>
                  <Icon />
                  {label}
                </Button>
              ))}
              <Button size="xs" variant="ghost" onClick={() => setSelected(new Set())}>
                Clear
              </Button>
            </>
          ) : null}
          {showMsg && state ? <FormMessage result={state} className="ml-auto" /> : null}
        </div>
      )}

      <Dialog ref={deleteRef} title={`Delete ${selected.size} lead(s)?`} description="Their history is deleted too. This cannot be undone.">
        <div className="flex justify-end gap-2">
          <Button size="md" onClick={() => deleteRef.current?.close()}>
            Cancel
          </Button>
          <Button
            size="md"
            variant="danger"
            onClick={() => {
              deleteRef.current?.close();
              runBulk("delete", true);
            }}
          >
            Delete
          </Button>
        </div>
      </Dialog>
    </div>
  );
}
