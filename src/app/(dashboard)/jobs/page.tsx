import type { Metadata } from "next";
import Link from "next/link";
import { CircleAlert, Timer } from "lucide-react";
import { cn } from "@/components/cn";
import { formatDateTime, formatDuration, formatNumber, humanize, truncate } from "@/components/format";
import { JobEnabledToggle, RunJobButton } from "@/components/jobs/job-controls";
import { Card } from "@/components/ui/card";
import { EmptyState, Expandable, Kbd, LinkTabs, PageHeader, Pre, TableWrap, type TabItem } from "@/components/ui/misc";
import { Pagination } from "@/components/ui/pagination";
import { RelativeTime } from "@/components/ui/relative-time";
import { JobStatusPill, Pill } from "@/components/ui/status-pill";
import { JOB_RUNS_PAGE_SIZE, getJobHealth, listJobRuns, parseJobRunFilters } from "@/lib/queries/jobs";
import { JOB_STATUSES } from "@/lib/types";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Jobs" };

function href(params: Record<string, string | undefined>) {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v) qs.set(k, v);
  const s = qs.toString();
  return s ? `/jobs?${s}` : "/jobs";
}

export default async function JobsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const filters = parseJobRunFilters(await searchParams);
  const [jobs, { rows, total }] = await Promise.all([getJobHealth(), listJobRuns(filters)]);
  const params = { job: filters.job, status: filters.status, idle: filters.showIdle ? "show" : undefined };
  const labels = Object.fromEntries(jobs.map((j) => [j.name, j.label]));
  const descriptions = Object.fromEntries(jobs.map((j) => [j.name, j.description]));

  const jobTabs: TabItem[] = [
    { key: "all", label: "All jobs", href: href({ ...params, job: undefined }) },
    ...jobs.map((j) => ({ key: j.name, label: j.label, href: href({ ...params, job: j.name }) })),
  ];

  return (
    <>
      <PageHeader
        title="Jobs"
        description={
          <>
            Cron jobs that move leads through the pipeline. The worker (<Kbd>npm run worker</Kbd>) runs them on schedule;
            disabled jobs are skipped by cron but can still be run by hand.
          </>
        }
      />

      <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3 min-[1680px]:grid-cols-5">
        {jobs.map((j) => (
          <Card key={j.name} className={cn("flex flex-col", !j.enabled && "border-dashed")}>
            <div className="flex items-start justify-between gap-2 px-4 pt-3">
              <div className="min-w-0">
                <h2 className="text-[13px] font-semibold">{j.label}</h2>
                <p className="font-mono text-2xs text-subtle">{j.name}</p>
              </div>
              <JobEnabledToggle job={j.name} enabled={j.enabled} />
            </div>
            <p className="px-4 pt-2 text-xs text-muted">{j.description}</p>
            <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 px-4 text-xs">
              <dt className="text-subtle">Schedule</dt>
              <dd className="text-right">
                <span className="text-fg">{j.scheduleText}</span>
                <span className="block font-mono text-2xs text-subtle">{j.schedule}</span>
              </dd>
              <dt className="text-subtle">Next</dt>
              <dd className="num text-right text-muted">{j.enabled ? (j.nextRunAt ? formatDateTime(j.nextRunAt) : "—") : "disabled"}</dd>
              <dt className="text-subtle">Last run</dt>
              <dd className="flex items-center justify-end gap-1.5 text-muted">
                {j.lastRun ? (
                  <>
                    <JobStatusPill status={j.lastRun.status} />
                    <RelativeTime value={j.lastRun.startedAt} />
                  </>
                ) : (
                  <Pill>Never</Pill>
                )}
              </dd>
              <dt className="text-subtle">Last success</dt>
              <dd className="text-right text-muted">
                <RelativeTime value={j.lastSuccessAt} />
              </dd>
              <dt className="text-subtle">24h</dt>
              <dd className="num text-right text-muted">
                {j.runs24h} runs · {formatNumber(j.processed24h)} pulled · {formatNumber(j.succeeded24h)} ok
                {j.failed24h ? <span className="text-tone-red"> · {formatNumber(j.failed24h)} failed</span> : null}
              </dd>
            </dl>
            <div className="mt-auto px-4 pb-3 pt-3">
              <RunJobButton job={j.name} size="sm" />
            </div>
          </Card>
        ))}
      </div>

      <Card className="mt-4">
        <div className="flex flex-col gap-2 border-b border-border px-4 py-3 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex items-center gap-2">
            <h2 className="text-[13px] font-semibold">Run history</h2>
            <span className="num text-xs text-subtle">{formatNumber(total)}</span>
          </div>
          <div className="flex flex-col gap-1 lg:flex-row lg:items-center lg:gap-3">
            <LinkTabs items={jobTabs} active={filters.job ?? "all"} />
            <LinkTabs
              items={[
                { key: "all", label: "Any status", href: href({ ...params, status: undefined }) },
                ...JOB_STATUSES.map((s) => ({ key: s, label: humanize(s), href: href({ ...params, status: s }) })),
              ]}
              active={filters.status ?? "all"}
            />
            <LinkTabs
              items={[
                { key: "hide", label: "Hide idle", href: href({ ...params, idle: undefined }) },
                { key: "show", label: "Show idle", href: href({ ...params, idle: "show" }) },
              ]}
              active={filters.showIdle ? "show" : "hide"}
            />
          </div>
        </div>
        {rows.length === 0 ? (
          <EmptyState
            icon={<Timer />}
            title={filters.job || filters.status || !filters.showIdle ? "No runs match this filter" : "No job runs yet"}
            description={
              filters.job || filters.status || !filters.showIdle ? (
                <Link href={href({ idle: "show" })} className="underline">
                  Show all runs, including idle
                </Link>
              ) : (
                "Start the worker or press Run now on a job above. Every run is recorded here."
              )
            }
          />
        ) : (
          <>
            <TableWrap>
              <table className="table-base min-w-[900px]">
                <thead>
                  <tr>
                    <th>Job</th>
                    <th>Trigger</th>
                    <th>Status</th>
                    <th className="text-right">Pulled</th>
                    <th className="text-right">OK</th>
                    <th className="text-right">Failed</th>
                    <th className="text-right">Duration</th>
                    <th>Started</th>
                    <th>Message</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.id} className="align-top">
                      <td>
                        <Link href={href({ ...params, job: r.job })} className="text-xs font-medium hover:underline">
                          {labels[r.job] ?? r.job}
                        </Link>
                        <span className="num block text-2xs text-subtle">#{r.id}</span>
                        <span className="mt-0.5 block max-w-[240px] text-2xs leading-snug text-subtle">{descriptions[r.job]}</span>
                      </td>
                      <td>
                        <span className={cn("font-mono text-2xs", r.trigger === "manual" ? "text-tone-sky" : "text-muted")}>{r.trigger}</span>
                      </td>
                      <td>
                        <JobStatusPill status={r.status} />
                      </td>
                      <td className="num text-right text-xs">{r.processed}</td>
                      <td className="num text-right text-xs text-tone-green">{r.succeeded || <span className="text-subtle">0</span>}</td>
                      <td className="num text-right text-xs">{r.failed ? <span className="text-tone-red">{r.failed}</span> : <span className="text-subtle">0</span>}</td>
                      <td className="num text-right text-xs text-muted">
                        {r.finishedAt ? formatDuration(r.startedAt, r.finishedAt) : r.status === "running" ? "running…" : "—"}
                      </td>
                      <td className="whitespace-nowrap text-xs text-muted">
                        <span className="num" title={r.startedAt.toISOString()}>
                          {formatDateTime(r.startedAt)}
                        </span>
                      </td>
                      <td className="max-w-[420px] text-xs">
                        {r.error ? (
                          <Expandable
                            summary={
                              <span className="inline-flex items-center gap-1 text-tone-red">
                                <CircleAlert className="size-3 shrink-0" />
                                {truncate(r.error.split("\n")[0], 90)}
                              </span>
                            }
                          >
                            <Pre className="text-2xs">{r.error}</Pre>
                          </Expandable>
                        ) : r.message ? (
                          r.message.length > 90 ? (
                            <Expandable summary={truncate(r.message, 90)}>
                              <Pre className="text-2xs">{r.message}</Pre>
                            </Expandable>
                          ) : (
                            <span className="text-muted">{r.message}</span>
                          )
                        ) : (
                          <span className="text-subtle">—</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableWrap>
            <Pagination page={filters.page} pageSize={JOB_RUNS_PAGE_SIZE} total={total} basePath="/jobs" params={params} />
          </>
        )}
      </Card>
    </>
  );
}
