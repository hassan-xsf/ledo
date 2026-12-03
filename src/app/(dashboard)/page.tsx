import Link from "next/link";
import { Activity, CircleAlert, Hammer, Megaphone, Send, Users } from "lucide-react";
import { ActivityFeed } from "@/components/overview/activity-feed";
import { Funnel } from "@/components/overview/funnel";
import { JobHealthStrip } from "@/components/overview/job-health";
import { LeadsPerDayChart } from "@/components/overview/leads-chart";
import { ButtonLink } from "@/components/ui/button";
import { Card, CardHeader } from "@/components/ui/card";
import { EmptyState, PageHeader, StatCard } from "@/components/ui/misc";
import { formatNumber } from "@/components/format";
import { getFunnel, getJobHealth, getLeadsPerDay, getRecentActivity, getTodayStats } from "@/lib/queries/overview";
import { outreachToday } from "@/lib/queries/outreach";
import { getSetting } from "@/lib/settings";

export const dynamic = "force-dynamic";

function Delta({ now, before }: { now: number; before: number }) {
  if (now === before) return <span className="text-subtle">same as yesterday</span>;
  const up = now > before;
  return (
    <span>
      <span className={up ? "text-tone-green" : "text-muted"}>
        {up ? "+" : "−"}
        {formatNumber(Math.abs(now - before))}
      </span>{" "}
      <span className="text-subtle">vs yesterday</span>
    </span>
  );
}

export default async function OverviewPage() {
  const products = (await getSetting("offer")).mode === "products";
  const [funnel, today, perDay, activity, jobs, limits, sentToday] = await Promise.all([
    getFunnel(products),
    getTodayStats(),
    getLeadsPerDay(14),
    getRecentActivity(15),
    getJobHealth(),
    getSetting("limits"),
    outreachToday(),
  ]);
  const last14 = perDay.reduce((a, d) => a + d.leads, 0);

  return (
    <>
      <PageHeader
        title="Overview"
        description={`${products ? "Discovery to pitch (products mode)" : "Discovery to demo to pitch"}, at a glance. Counts for today are since 00:00 UTC.`}
        actions={
          <>
            <ButtonLink href="/campaigns" variant="secondary">
              <Megaphone />
              Campaigns
            </ButtonLink>
            <ButtonLink href="/leads" variant="primary">
              <Users />
              All leads
            </ButtonLink>
          </>
        }
      />

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard
          label="New leads today"
          value={formatNumber(today.newLeads)}
          icon={<Users />}
          sub={<Delta now={today.newLeads} before={today.newLeadsYesterday} />}
        />
        {products ? (
          <StatCard
            label="Ready to send"
            value={formatNumber(funnel.byStatus.demo_ready ?? 0)}
            icon={<Megaphone />}
            tone="teal"
            sub={<span className="text-subtle">website leads waiting for outreach</span>}
          />
        ) : (
          <StatCard
            label="Demos built"
            value={formatNumber(today.demosBuilt)}
            icon={<Hammer />}
            tone="teal"
            sub={<Delta now={today.demosBuilt} before={today.demosBuiltYesterday} />}
          />
        )}
        <StatCard
          label="Messages sent"
          value={
            <span>
              {formatNumber(today.messagesSent)}
              <span className="text-base font-normal text-subtle"> / {formatNumber(limits.dailyOutreachCap)}</span>
            </span>
          }
          icon={<Send />}
          tone="indigo"
          sub={
            <span>
              {sentToday.forms} form · {sentToday.emails} email
              {today.dryRunSent ? <span className="text-tone-amber"> · {today.dryRunSent} dry run</span> : null}
            </span>
          }
        />
        <StatCard
          label="Failures"
          value={formatNumber(today.leadsFailed)}
          icon={<CircleAlert />}
          tone={today.leadsFailed || today.jobErrors ? "red" : undefined}
          sub={
            <span>
              leads failed ·{" "}
              <span className={today.jobErrors ? "text-tone-red" : undefined}>
                {today.jobErrors} job error{today.jobErrors === 1 ? "" : "s"}
              </span>
            </span>
          }
        />
      </div>

      <div className="mt-4 grid grid-cols-1 gap-4 xl:grid-cols-[1.25fr_1fr]">
        <Card>
          <CardHeader
            title="Pipeline funnel"
            description="Leads that reached each stage, with step conversion"
            actions={<span className="num text-xs text-muted">{formatNumber(funnel.total)} total</span>}
          />
          <div className="px-4 py-4">
            {funnel.total === 0 ? (
              <EmptyState
                className="py-6"
                icon={<Megaphone />}
                title="No leads yet"
                description="Create a campaign and run discovery, or import a CSV of businesses on the Leads page."
                action={
                  <ButtonLink href="/campaigns" variant="primary">
                    Create a campaign
                  </ButtonLink>
                }
              />
            ) : (
              <Funnel stages={funnel.stages} />
            )}
            {funnel.total > 0 ? (
              <div className="mt-4 flex flex-wrap gap-x-4 gap-y-1 border-t border-border pt-3 text-xs text-muted">
                {(["failed", "disqualified", "paused", "suppressed", "lost"] as const).map((s) => (
                  <Link key={s} href={`/leads?status=${s}`} className="hover:text-fg">
                    <span className="capitalize">{s}</span>{" "}
                    <span className="num text-fg">{formatNumber(funnel.byStatus[s] ?? 0)}</span>
                  </Link>
                ))}
              </div>
            ) : null}
          </div>
        </Card>

        <Card>
          <CardHeader
            title="New leads per day"
            description="Last 14 days, UTC"
            actions={<span className="num text-xs text-muted">{formatNumber(last14)} total</span>}
          />
          <div className="px-4 pb-3 pt-6">
            <LeadsPerDayChart data={perDay} />
          </div>
        </Card>
      </div>

      <Card className="mt-4">
        <CardHeader
          title="Job health"
          description="Last run, next scheduled run and 24h activity for each cron job"
          actions={
            <ButtonLink href="/jobs" variant="ghost" size="xs">
              View runs
            </ButtonLink>
          }
        />
        <JobHealthStrip jobs={jobs} />
      </Card>

      <Card className="mt-4">
        <CardHeader title="Recent activity" description="Latest events across all leads" icon={<Activity />} />
        {activity.length === 0 ? (
          <EmptyState
            icon={<Activity />}
            title="Nothing has happened yet"
            description={`Events appear here as jobs discover, scrape${products ? "" : ", build"} and contact leads.`}
          />
        ) : (
          <div className="max-h-[520px] overflow-y-auto">
            <ActivityFeed items={activity} />
          </div>
        )}
      </Card>
    </>
  );
}
