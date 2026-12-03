import type { Metadata } from "next";
import { Download, SearchX, Upload, Users } from "lucide-react";
import { LeadFilterBar } from "@/components/leads/lead-filters";
import { ImportLeadsForm } from "@/components/leads/import-form";
import { LeadsTable } from "@/components/leads/leads-table";
import { LEAD_STATUS_META } from "@/components/tones";
import { buttonClass, ButtonLink } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EmptyState, LinkTabs, PageHeader, type TabItem } from "@/components/ui/misc";
import { Pagination } from "@/components/ui/pagination";
import { formatNumber } from "@/components/format";
import { campaignOptions } from "@/lib/queries/campaigns";
import {
  LEADS_PAGE_SIZE,
  leadFilterParams,
  leadStatusCounts,
  listLeads,
  parseLeadFilters,
} from "@/lib/queries/leads";
import { getSetting } from "@/lib/settings";
import { LEAD_STATUSES } from "@/lib/types";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Leads" };

function toQuery(params: Record<string, string | undefined>) {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v) qs.set(k, v);
  const s = qs.toString();
  return s ? `?${s}` : "";
}

export default async function LeadsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const filters = parseLeadFilters(await searchParams);
  const [{ rows, total }, counts, campaigns, offer] = await Promise.all([
    listLeads(filters),
    leadStatusCounts(filters),
    campaignOptions(),
    getSetting("offer"),
  ]);
  const params = leadFilterParams(filters);
  const anyFilter = !!(filters.q || filters.campaignId || filters.has || filters.status);

  const tabs: TabItem[] = [
    { key: "all", label: "All", count: counts.all, href: `/leads${toQuery({ ...params, status: undefined })}` },
    ...LEAD_STATUSES.filter((s) => (counts[s] ?? 0) > 0 || s === filters.status).map((s) => ({
      key: s,
      label: LEAD_STATUS_META[s].label,
      count: counts[s] ?? 0,
      tone: LEAD_STATUS_META[s].tone,
      href: `/leads${toQuery({ ...params, status: s })}`,
    })),
  ];

  return (
    <>
      <PageHeader
        title="Leads"
        meta={<span className="num rounded bg-surface-2 px-1.5 py-0.5 text-xs text-muted">{formatNumber(counts.all)}</span>}
        description="Every business the pipeline has found, where it is, and what happened to it."
        actions={
          <>
            <a href={`/leads/export${toQuery(params)}`} className={buttonClass("secondary", "sm")} download>
              <Download />
              Export CSV
            </a>
            <ButtonLink href="#import" variant="secondary">
              <Upload />
              Import CSV
            </ButtonLink>
          </>
        }
      />

      <Card>
        <div className="flex flex-col gap-3 border-b border-border px-4 py-3">
          <LinkTabs items={tabs} active={filters.status ?? "all"} />
          <LeadFilterBar filters={filters} campaigns={campaigns} />
        </div>
        {rows.length === 0 ? (
          anyFilter ? (
            <EmptyState
              icon={<SearchX />}
              title="No leads match these filters"
              description="Try a different status, campaign or search term."
              action={
                <ButtonLink href="/leads" variant="secondary">
                  Clear all filters
                </ButtonLink>
              }
            />
          ) : (
            <EmptyState
              icon={<Users />}
              title="No leads yet"
              description="Leads appear here once a campaign's discovery job runs. You can also import a CSV below."
              action={
                <ButtonLink href="/campaigns" variant="primary">
                  Set up a campaign
                </ButtonLink>
              }
            />
          )
        ) : (
          <>
            <LeadsTable rows={rows} sort={{ sort: filters.sort, dir: filters.dir }} baseParams={params} showDemo={offer.mode === "websites"} />
            <Pagination page={filters.page} pageSize={LEADS_PAGE_SIZE} total={total} basePath="/leads" params={params} />
          </>
        )}
      </Card>

      <Card id="import" className="mt-4 scroll-mt-6">
        <div className="border-b border-border px-4 py-3">
          <h2 className="text-[13px] font-semibold">Import leads from CSV</h2>
          <p className="mt-0.5 text-xs text-muted">
            Rows are de-duplicated by domain; existing leads are skipped. Imported leads start as discovered and go through scraping.
          </p>
        </div>
        <div className="px-4 py-4">
          <ImportLeadsForm campaigns={campaigns} />
        </div>
      </Card>
    </>
  );
}
