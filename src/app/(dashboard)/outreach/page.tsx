import type { Metadata } from "next";
import Link from "next/link";
import { CircleAlert, FileText, Mail, Search, Send } from "lucide-react";
import { cn } from "@/components/cn";
import { formatNumber, humanize } from "@/components/format";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input, Select } from "@/components/ui/input";
import { EmptyState, Expandable, LinkTabs, PageHeader, Pre, StatCard, TableWrap, type TabItem } from "@/components/ui/misc";
import { Pagination } from "@/components/ui/pagination";
import { RelativeTime } from "@/components/ui/relative-time";
import { DryRunBadge, GeneratedByBadge, OutreachStatusPill, StatusPill } from "@/components/ui/status-pill";
import { OUTREACH_STATUS_TONE } from "@/components/tones";
import {
  OUTREACH_PAGE_SIZE,
  listOutreach,
  outreachStatusCounts,
  outreachToday,
  parseOutreachFilters,
} from "@/lib/queries/outreach";
import { getSetting } from "@/lib/settings";
import { OUTREACH_STATUSES } from "@/lib/types";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Outreach" };

function href(params: Record<string, string | undefined>) {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v) qs.set(k, v);
  const s = qs.toString();
  return s ? `/outreach?${s}` : "/outreach";
}

export default async function OutreachPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const filters = parseOutreachFilters(await searchParams);
  const [{ rows, total }, counts, today, limits] = await Promise.all([
    listOutreach(filters),
    outreachStatusCounts(filters),
    outreachToday(),
    getSetting("limits"),
  ]);
  const params = { channel: filters.channel, status: filters.status, dry: filters.dryRun, q: filters.q };
  const dryRunEnv = process.env.OUTREACH_DRY_RUN !== "false";
  // Same rule as the outreach job: dry-run sends count toward the cap only while dry run is on.
  const capUsed = dryRunEnv ? today.sent : today.sent - today.dryRun;
  const cap = limits.dailyOutreachCap;
  const pct = cap ? Math.min(100, (capUsed / cap) * 100) : 0;


  const tabs: TabItem[] = [
    { key: "all", label: "All", count: counts.all, href: href({ ...params, status: undefined }) },
    ...OUTREACH_STATUSES.map((s) => ({
      key: s,
      label: humanize(s),
      count: counts[s] ?? 0,
      tone: OUTREACH_STATUS_TONE[s],
      href: href({ ...params, status: s }),
    })),
  ];

  return (
    <>
      <PageHeader
        title="Outreach"
        description="Every contact-form submission and email the outreach job has made or attempted."
        meta={dryRunEnv ? <DryRunBadge /> : null}
      />

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="col-span-2 rounded-lg border border-border bg-surface px-4 py-3 shadow-panel">
          <div className="flex items-center justify-between">
            <span className="label">Today vs daily cap</span>
            <Link href="/settings#limits" className="text-2xs text-subtle hover:text-fg">
              Change cap
            </Link>
          </div>
          <div className="mt-2 flex items-baseline gap-1.5">
            <span className="num text-2xl font-semibold tracking-tight">{formatNumber(capUsed)}</span>
            <span className="num text-base text-subtle">/ {formatNumber(cap)}</span>
            <span className="ml-auto text-xs text-muted">{cap ? `${formatNumber(Math.max(0, cap - capUsed))} left today` : "cap is 0: outreach paused"}</span>
          </div>
          <div className="mt-2.5 h-1.5 overflow-hidden rounded-full bg-surface-3" role="progressbar" aria-valuenow={capUsed} aria-valuemin={0} aria-valuemax={cap} aria-label="Daily cap used">
            <div className={cn("h-full rounded-full", pct >= 100 ? "bg-tone-amber" : "bg-accent")} style={{ width: `${pct}%` }} />
          </div>
          <p className="mt-1.5 text-2xs text-subtle">
            Since 00:00 UTC. {dryRunEnv ? "Dry-run sends count toward the cap while dry run is on." : "Only real sends count."} Window{" "}
            {String(limits.sendWindowStartHour).padStart(2, "0")}:00–{String(limits.sendWindowEndHour).padStart(2, "0")}:00 in each lead's local time.
          </p>
        </div>
        <StatCard label="Forms today" value={formatNumber(today.forms)} icon={<FileText />} sub={today.dryRun ? <span className="text-tone-amber">{today.dryRun} dry run</span> : "submitted"} />
        <StatCard
          label="Emails today"
          value={formatNumber(today.emails)}
          icon={<Mail />}
          sub={today.failed ? <span className="text-tone-red">{today.failed} failed today</span> : "sent"}
          tone={today.failed ? "red" : undefined}
        />
      </div>

      <Card className="mt-4">
        <div className="flex flex-col gap-3 border-b border-border px-4 py-3">
          <LinkTabs items={tabs} active={filters.status ?? "all"} />
          <form action="/outreach" method="get" className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
            {filters.status ? <input type="hidden" name="status" value={filters.status} /> : null}
            <div className="relative sm:w-72">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-subtle" />
              <Input name="q" type="search" defaultValue={filters.q} placeholder="Search business, recipient or subject" aria-label="Search" className="pl-8" />
            </div>
            <Select name="channel" defaultValue={filters.channel ?? ""} aria-label="Channel" className="sm:w-40">
              <option value="">Any channel</option>
              <option value="form">Contact form</option>
              <option value="email">Email</option>
            </Select>
            <Select name="dry" defaultValue={filters.dryRun ?? ""} aria-label="Dry run" className="sm:w-40">
              <option value="">Live and dry run</option>
              <option value="no">Live only</option>
              <option value="yes">Dry run only</option>
            </Select>
            <div className="flex items-center gap-2">
              <Button type="submit" size="md">
                Apply
              </Button>
              {filters.q || filters.channel || filters.dryRun ? (
                <Link href={filters.status ? `/outreach?status=${filters.status}` : "/outreach"} className="text-xs text-muted hover:text-fg">
                  Clear filters
                </Link>
              ) : null}
            </div>
          </form>
        </div>

        {rows.length === 0 ? (
          <EmptyState
            icon={<Send />}
            title={counts.all === 0 && !filters.q && !filters.channel && !filters.dryRun ? "No outreach yet" : "No messages match these filters"}
            description="Messages appear here once leads are ready to send and the outreach job contacts them."
          />
        ) : (
          <>
            <TableWrap className="max-h-[calc(100vh/var(--zoom)_-_14rem)] overflow-y-auto">
              <table className="table-base min-w-[1000px]">
                <thead>
                  <tr>
                    <th>Lead</th>
                    <th>Channel</th>
                    <th>Status</th>
                    <th>Recipient</th>
                    <th>Subject</th>
                    <th>Mode · copy</th>
                    <th className="text-right">Sent</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((m) => (
                    <tr key={m.id} className="align-top">
                      <td className="max-w-[220px]">
                        <Link href={`/leads/${m.leadId}`} className="block truncate text-[13px] font-medium hover:underline">
                          {m.businessName}
                        </Link>
                        <div className="mt-0.5 flex items-center gap-1.5">
                          <span className="truncate font-mono text-2xs text-subtle">{m.domain}</span>
                          <StatusPill status={m.leadStatus} className="!h-4 !px-1.5" />
                        </div>
                      </td>
                      <td>
                        <span className="inline-flex items-center gap-1 text-xs capitalize text-muted">
                          {m.channel === "form" ? <FileText className="size-3.5" /> : <Mail className="size-3.5" />}
                          {m.channel}
                        </span>
                      </td>
                      <td>
                        <OutreachStatusPill status={m.status} />
                      </td>
                      <td className="max-w-[200px]">
                        <span className="block truncate font-mono text-xs text-muted" title={m.recipient ?? undefined}>
                          {m.recipient ?? "—"}
                        </span>
                      </td>
                      <td className="max-w-[360px] text-xs">
                        <Expandable summary={<span className="text-fg">{m.subject || "(no subject)"}</span>}>
                          <Pre>{m.body}</Pre>
                          {m.screenshotPath ? <p className="mt-1 font-mono text-2xs text-subtle">screenshot: {m.screenshotPath}</p> : null}
                        </Expandable>
                        {m.error ? (
                          <p className="mt-1 flex items-start gap-1 text-tone-red">
                            <CircleAlert className="mt-0.5 size-3 shrink-0" />
                            <span className="line-clamp-2 break-words">{m.error}</span>
                          </p>
                        ) : null}
                      </td>
                      <td>
                        <div className="flex flex-col items-start gap-1">
                          {m.dryRun ? <DryRunBadge /> : <span className="font-mono text-[10px] uppercase tracking-wider text-tone-green">Live</span>}
                          <GeneratedByBadge value={m.generatedBy} />
                        </div>
                      </td>
                      <td className="text-right text-xs text-muted">
                        <RelativeTime value={m.sentAt ?? m.createdAt} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableWrap>
            <Pagination page={filters.page} pageSize={OUTREACH_PAGE_SIZE} total={total} basePath="/outreach" params={params} />
          </>
        )}
      </Card>
    </>
  );
}
