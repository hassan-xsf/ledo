import type { Metadata } from "next";
import { Ban, BarChart3, Camera, FileText, FlaskConical, MessageCircle, Send } from "lucide-react";
import { formatNumber } from "@/components/format";
import { Card, CardHeader } from "@/components/ui/card";
import { EmptyState, LinkTabs, PageHeader, StatCard, TableWrap, type TabItem } from "@/components/ui/misc";
import { currentUser } from "@/lib/current-user";
import { byDay, pitchStats, workStats } from "@/lib/queries/stats";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Stats" };

const DAYS = 90;

export default async function StatsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const me = await currentUser();
  const sp = await searchParams;
  const [rows, pitches] = await Promise.all([workStats(DAYS), me.role === "admin" ? pitchStats() : []]);
  // Interns only ever see their own numbers.
  const who = me.role === "intern" ? me.name : typeof sp.user === "string" && sp.user ? sp.user : undefined;
  const history = byDay(rows, who);
  const todayKey = new Date().toISOString().slice(0, 10);
  const today = history.find((d) => d.day === todayKey) ?? { forms: 0, insta: 0, fb: 0, other: 0, skipped: 0 };
  const sum = (k: keyof typeof today) => history.reduce((n, d) => n + d[k], 0);

  const people = [...new Set(rows.map((r) => r.who))].sort();
  const tabs: TabItem[] = [
    { key: "", label: "Everyone", href: "/stats" },
    ...people.map((p) => ({ key: p, label: p, href: `/stats?user=${encodeURIComponent(p)}` })),
  ];

  return (
    <>
      <PageHeader title="Stats" description={`Forms filled, DMs sent and leads skipped by hand, per UTC day (last ${DAYS} days).`} />

      {me.role === "admin" && people.length > 1 ? <LinkTabs items={tabs} active={who ?? ""} className="mb-4" /> : null}

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        <StatCard label="Forms today" value={formatNumber(today.forms)} icon={<FileText />} />
        <StatCard label="Insta today" value={formatNumber(today.insta)} icon={<Camera />} />
        <StatCard label="FB today" value={formatNumber(today.fb)} icon={<MessageCircle />} />
        <StatCard label="Other DMs today" value={formatNumber(today.other)} sub="WhatsApp, email" icon={<Send />} />
        <StatCard label="Skipped today" value={formatNumber(today.skipped)} icon={<Ban />} tone="amber" />
      </div>

      {pitches.length ? (
        <Card className="mt-6">
          <CardHeader title="Pitch A/B" description="Products mode: leads pitched and replies per variant (A = even lead id)." icon={<FlaskConical />} />
          <TableWrap>
            <table className="table-base">
              <thead>
                <tr>
                  <th>Variant</th>
                  <th>Leads</th>
                  <th className="text-right">Contacted</th>
                  <th className="text-right">Replied</th>
                  <th className="text-right">Reply rate</th>
                </tr>
              </thead>
              <tbody>
                {pitches.map((p) => (
                  <tr key={`${p.variant}-${p.kind}`}>
                    <td className="font-medium">{p.variant}</td>
                    <td className="text-muted">{p.kind}</td>
                    <td className="num text-right">{formatNumber(p.contacted)}</td>
                    <td className="num text-right">{formatNumber(p.replied)}</td>
                    <td className="num text-right">{p.contacted ? `${((100 * p.replied) / p.contacted).toFixed(1)}%` : "-"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        </Card>
      ) : null}

      <Card className="mt-6">
        <CardHeader title="History" icon={<BarChart3 />} />
        {history.length === 0 ? (
          <EmptyState icon={<BarChart3 />} title="Nothing yet" description="Days show up here once a form is sent, a DM logged or a lead skipped." />
        ) : (
          <TableWrap>
            <table className="table-base">
              <thead>
                <tr>
                  <th>Day</th>
                  <th className="text-right">Forms</th>
                  <th className="text-right">Insta</th>
                  <th className="text-right">FB</th>
                  <th className="text-right">Other</th>
                  <th className="text-right">Skipped</th>
                  <th className="text-right">Done</th>
                </tr>
              </thead>
              <tbody>
                {history.map((d) => (
                  <tr key={d.day}>
                    <td className="num">{d.day === todayKey ? `${d.day} (today)` : d.day}</td>
                    <td className="num text-right">{d.forms}</td>
                    <td className="num text-right">{d.insta}</td>
                    <td className="num text-right">{d.fb}</td>
                    <td className="num text-right">{d.other}</td>
                    <td className="num text-right text-muted">{d.skipped}</td>
                    <td className="num text-right font-medium">{d.forms + d.insta + d.fb + d.other}</td>
                  </tr>
                ))}
                <tr className="font-medium">
                  <td>Total</td>
                  <td className="num text-right">{sum("forms")}</td>
                  <td className="num text-right">{sum("insta")}</td>
                  <td className="num text-right">{sum("fb")}</td>
                  <td className="num text-right">{sum("other")}</td>
                  <td className="num text-right text-muted">{sum("skipped")}</td>
                  <td className="num text-right">{sum("forms") + sum("insta") + sum("fb") + sum("other")}</td>
                </tr>
              </tbody>
            </table>
          </TableWrap>
        )}
      </Card>
    </>
  );
}
