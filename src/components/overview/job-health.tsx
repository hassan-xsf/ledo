import Link from "next/link";
import { cn } from "@/components/cn";
import { formatDateTime } from "@/components/format";
import { RunJobButton } from "@/components/jobs/job-controls";
import { JobStatusPill, Pill } from "@/components/ui/status-pill";
import { RelativeTime } from "@/components/ui/relative-time";
import type { JobHealth } from "@/lib/queries/jobs";

export function JobHealthStrip({ jobs }: { jobs: JobHealth[] }) {
  return (
    <div className="grid grid-cols-1 divide-y divide-border sm:grid-cols-2 sm:divide-y-0 lg:grid-cols-5 lg:divide-x">
      {jobs.map((j) => (
        <div key={j.name} className={cn("flex flex-col gap-2 px-4 py-3", !j.enabled && "opacity-70")}>
          <div className="flex items-center justify-between gap-2">
            <Link href={`/jobs?job=${j.name}`} className="text-[13px] font-medium text-fg hover:underline">
              {j.label}
            </Link>
            {j.enabled ? (
              j.lastRun ? (
                <JobStatusPill status={j.lastRun.status} />
              ) : (
                <Pill tone="neutral">Never run</Pill>
              )
            ) : (
              <Pill tone="orange">Disabled</Pill>
            )}
          </div>
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-xs">
            <dt className="text-subtle">Last</dt>
            <dd className="text-right text-muted">
              <RelativeTime value={j.lastRun?.startedAt} />
            </dd>
            <dt className="text-subtle">Next</dt>
            <dd className="num text-right text-muted" title={j.scheduleText}>
              {j.enabled ? (j.nextRunAt ? formatDateTime(j.nextRunAt) : "—") : "paused"}
            </dd>
            <dt className="text-subtle">24h</dt>
            <dd className="num text-right text-muted">
              {j.runs24h} runs
              {j.errors24h ? <span className="text-tone-red"> · {j.errors24h} err</span> : null}
            </dd>
          </dl>
          <div className="flex items-center justify-between gap-2">
            <span className="truncate text-2xs text-subtle">{j.scheduleText}</span>
            <RunJobButton job={j.name} />
          </div>
        </div>
      ))}
    </div>
  );
}
