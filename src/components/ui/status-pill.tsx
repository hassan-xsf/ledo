import type { ReactNode } from "react";
import { cn } from "@/components/cn";
import {
  JOB_STATUS_TONE,
  LEAD_STATUS_META,
  OUTREACH_STATUS_TONE,
  TONE_CLASSES,
  type Tone,
} from "@/components/tones";
import { humanize } from "@/components/format";
import type { JobStatus, LeadStatus, OutreachStatus } from "@/lib/types";

export function Pill({
  tone = "neutral",
  dot = true,
  className,
  title,
  children,
}: {
  tone?: Tone;
  dot?: boolean;
  className?: string;
  title?: string;
  children: ReactNode;
}) {
  const t = TONE_CLASSES[tone];
  return (
    <span
      title={title}
      className={cn(
        "inline-flex h-5 items-center gap-1.5 whitespace-nowrap rounded-full px-2 text-2xs font-medium ring-1 ring-inset",
        t.pill,
        className,
      )}
    >
      {dot ? <span className={cn("size-1.5 rounded-full", t.dot)} aria-hidden /> : null}
      {children}
    </span>
  );
}

export function StatusPill({ status, className }: { status: LeadStatus | string; className?: string }) {
  const meta = LEAD_STATUS_META[status as LeadStatus];
  return (
    <Pill tone={meta?.tone ?? "neutral"} title={meta?.hint} className={className}>
      {meta?.label ?? humanize(status)}
    </Pill>
  );
}

export function JobStatusPill({ status }: { status: JobStatus | "skipped" | string }) {
  const tone = JOB_STATUS_TONE[status as JobStatus] ?? "neutral";
  return (
    <Pill tone={tone} className={status === "running" ? "[&>span]:animate-pulse" : undefined}>
      {humanize(status)}
    </Pill>
  );
}

export function OutreachStatusPill({ status }: { status: OutreachStatus | string }) {
  return <Pill tone={OUTREACH_STATUS_TONE[status as OutreachStatus] ?? "neutral"}>{humanize(status)}</Pill>;
}

export function DryRunBadge({ className }: { className?: string }) {
  return (
    <span
      title="Dry run: nothing was actually sent"
      className={cn(
        "inline-flex h-4 items-center rounded border border-tone-amber/30 bg-tone-amber/10 px-1 font-mono text-[10px] font-medium uppercase tracking-wider text-tone-amber",
        className,
      )}
    >
      Dry run
    </span>
  );
}

/** Who wrote an outreach message's copy: the AI or the settings template. */
export function GeneratedByBadge({ value, className }: { value: "ai" | "template" | string | null | undefined; className?: string }) {
  if (!value) return null;
  const ai = value === "ai";
  return (
    <span
      title={ai ? "Copy written by the AI" : "Copy rendered from the settings template"}
      className={cn(
        "inline-flex h-4 items-center rounded border px-1 font-mono text-[10px] font-medium uppercase tracking-wider",
        ai ? "border-tone-violet/30 bg-tone-violet/10 text-tone-violet" : "border-border-strong bg-surface-3 text-muted",
        className,
      )}
    >
      {ai ? "AI" : "Template"}
    </span>
  );
}
