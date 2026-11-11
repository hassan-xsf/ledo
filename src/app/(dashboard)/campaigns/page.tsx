import type { Metadata } from "next";
import Link from "next/link";
import { Megaphone, Pencil } from "lucide-react";
import { CampaignForm } from "@/components/campaigns/campaign-form";
import { CampaignActiveToggle, DeleteCampaignButton, GenerateCampaignsButton, RunDiscoveryButton } from "@/components/campaigns/campaign-row-actions";
import { cn } from "@/components/cn";
import { formatNumber } from "@/components/format";
import { LEAD_STATUS_META, TONE_CLASSES } from "@/components/tones";
import { ButtonLink } from "@/components/ui/button";
import { Card, CardHeader } from "@/components/ui/card";
import { EmptyState, PageHeader, TableWrap } from "@/components/ui/misc";
import { RelativeTime } from "@/components/ui/relative-time";
import { listCampaigns } from "@/lib/queries/campaigns";
import { getSetting, nicheNames } from "@/lib/settings";
import { LEAD_STATUSES, type LeadStatus } from "@/lib/types";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Campaigns" };

function StatusBreakdown({ id, byStatus, total }: { id: number; byStatus: Partial<Record<LeadStatus, number>>; total: number }) {
  if (!total) return <span className="text-xs text-subtle">No leads yet</span>;
  const present = LEAD_STATUSES.filter((s) => (byStatus[s] ?? 0) > 0);
  return (
    <div className="flex min-w-[220px] flex-col gap-1.5">
      <div className="flex h-1.5 gap-[2px] overflow-hidden rounded-full" aria-hidden>
        {present.map((s) => (
          <span key={s} className={cn("h-full", TONE_CLASSES[LEAD_STATUS_META[s].tone].bar)} style={{ width: `${((byStatus[s] ?? 0) / total) * 100}%` }} />
        ))}
      </div>
      <div className="flex flex-wrap gap-x-2.5 gap-y-0.5">
        {present.map((s) => (
          <Link key={s} href={`/leads?campaign=${id}&status=${s}`} className="inline-flex items-center gap-1 text-2xs text-muted hover:text-fg">
            <span className={cn("size-1.5 rounded-full", TONE_CLASSES[LEAD_STATUS_META[s].tone].dot)} />
            {LEAD_STATUS_META[s].label}
            <span className="num text-fg">{byStatus[s]}</span>
          </Link>
        ))}
      </div>
    </div>
  );
}

export default async function CampaignsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const editId = Number.parseInt(String(sp.edit ?? ""), 10);
  const [campaigns, niches] = await Promise.all([listCampaigns(), getSetting("niches")]);
  const websiteNiches = nicheNames(niches, "website");
  const offered = (n: string) => websiteNiches.includes(n.toLowerCase());
  const editing = campaigns.find((c) => c.id === editId) ?? null;
  const activeCount = campaigns.filter((c) => c.active).length;

  return (
    <>
      <PageHeader
        title="Campaigns"
        description="Searches the discovery job runs on its schedule. When fewer than 10 are active, the AI adds new ones automatically; a campaign turns itself off once every result page is read."
        actions={<GenerateCampaignsButton />}
        meta={
          campaigns.length ? (
            <span className="num rounded bg-surface-2 px-1.5 py-0.5 text-xs text-muted">
              {activeCount}/{campaigns.length} active
            </span>
          ) : null
        }
      />

      <div className="grid grid-cols-1 gap-4 2xl:grid-cols-[1fr_340px]">
        <Card className="min-w-0">
          {campaigns.length === 0 ? (
            <EmptyState
              icon={<Megaphone />}
              title="No campaigns yet"
              description="Create one to start discovering leads, e.g. niche “landscaping” in “Austin, TX”."
              action={
                <ButtonLink href="#campaign-form" variant="primary">
                  Create a campaign
                </ButtonLink>
              }
            />
          ) : (
            <TableWrap>
              <table className="table-base min-w-[900px]">
                <thead>
                  <tr>
                    <th>Campaign</th>
                    <th>Active</th>
                    <th className="text-right">Per run</th>
                    <th className="text-right">Found</th>
                    <th>Leads by status</th>
                    <th>Last run</th>
                    <th className="text-right">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {campaigns.map((c) => (
                    <tr key={c.id} className={cn(editing?.id === c.id && "bg-accent/[0.06]", !c.active && "[&_td]:opacity-80")}>
                      <td className="max-w-[260px]">
                        <Link href={`/leads?campaign=${c.id}`} className="block truncate font-medium text-fg hover:underline">
                          {c.name}
                        </Link>
                        <span className="block truncate text-xs text-muted">
                          {!offered(c.niche) ? <span className="mr-1.5 rounded bg-tone-amber/15 px-1 text-2xs text-tone-amber" title="Not in Settings → Niches; discovery skips it">not offered</span> : null}
                          {c.query ? <span className="font-mono">“{c.query}”</span> : `${c.niche} · ${c.location}`}
                        </span>
                      </td>
                      <td>
                        <CampaignActiveToggle id={c.id} active={c.active} />
                      </td>
                      <td className="num text-right text-xs">{c.maxLeadsPerRun}</td>
                      <td className="num text-right text-xs">
                        <span title="Total businesses found by discovery">{formatNumber(c.totalFound)}</span>
                        <span className="block text-2xs text-subtle">{formatNumber(c.leadCount)} leads</span>
                      </td>
                      <td>
                        <StatusBreakdown id={c.id} byStatus={c.byStatus} total={c.leadCount} />
                      </td>
                      <td className="text-xs text-muted">
                        {c.lastRunAt ? <RelativeTime value={c.lastRunAt} /> : <span className="text-subtle">Never</span>}
                      </td>
                      <td>
                        <div className="flex items-start justify-end gap-1">
                          <RunDiscoveryButton id={c.id} />
                          <ButtonLink href={`/campaigns?edit=${c.id}#campaign-form`} variant="ghost" size="xs" title="Edit">
                            <Pencil />
                            <span className="sr-only">Edit</span>
                          </ButtonLink>
                          <DeleteCampaignButton id={c.id} name={c.name} />
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableWrap>
          )}
        </Card>

        <Card id="campaign-form" className="h-fit scroll-mt-6">
          <CardHeader
            title={editing ? `Edit “${editing.name}”` : "New campaign"}
            description={editing ? "Changes apply from the next discovery run." : "Discovery searches Google Places for this niche and location."}
          />
          <div className="max-w-2xl px-4 py-4">
            <CampaignForm key={editing?.id ?? "new"} campaign={editing} niches={websiteNiches} />
          </div>
        </Card>
      </div>
    </>
  );
}
