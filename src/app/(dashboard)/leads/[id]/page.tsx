import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ChevronLeft, Clock, TriangleAlert } from "lucide-react";
import { DomainLink } from "@/components/leads/lead-cells";
import { LeadDangerButtons, LeadRunButtons, LeadStatusButtons, NotesForm } from "@/components/leads/lead-actions";
import {
  BrandingPanel,
  BusinessPanel,
  ContactFormPanel,
  DemoPanel,
  EmailsPanel,
  MessagesPanel,
  TimelinePanel,
} from "@/components/leads/lead-panels";
import { Card, CardHeader } from "@/components/ui/card";
import { RelativeTime } from "@/components/ui/relative-time";
import { StatusPill } from "@/components/ui/status-pill";
import { LEAD_STATUS_META } from "@/components/tones";
import { getLeadDetail } from "@/lib/queries/leads";
import { getSetting } from "@/lib/settings";

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ id: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { id } = await params;
  return { title: `Lead #${id}` };
}

export default async function LeadDetailPage({ params }: Props) {
  const { id: raw } = await params;
  const id = Number.parseInt(raw, 10);
  if (!Number.isInteger(id) || id <= 0) notFound();
  const [detail, offer] = await Promise.all([getLeadDetail(id), getSetting("offer")]);
  const products = offer.mode === "products";
  if (!detail) notFound();
  const { lead, campaign, events, messages } = detail;
  const locked = lead.lockedAt && Date.now() - lead.lockedAt.getTime() < 15 * 60_000;

  return (
    <>
      <Link href="/leads" className="mb-3 inline-flex items-center gap-1 text-xs text-muted hover:text-fg">
        <ChevronLeft className="size-3.5" />
        Leads
      </Link>

      <div className="flex flex-col gap-4 pb-5 lg:flex-row lg:items-start lg:justify-between">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-lg font-semibold tracking-tight">{lead.businessName}</h1>
            <StatusPill status={lead.status} />
            {lead.failedStage && lead.status === "failed" ? (
              <span className="text-xs text-tone-red">at {lead.failedStage}</span>
            ) : null}
            <span className="num text-xs text-subtle">#{lead.id}</span>
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
            <DomainLink url={lead.websiteUrl} domain={lead.domain} />
            <span>{LEAD_STATUS_META[lead.status]?.hint}</span>
            <span className="inline-flex items-center gap-1">
              <Clock className="size-3" /> updated <RelativeTime value={lead.updatedAt} />
            </span>
            {locked ? <span className="text-tone-sky">A job is working on this lead right now</span> : null}
          </div>
        </div>
      </div>

      {lead.lastError ? (
        <div className="mb-4 flex items-start gap-2.5 rounded-lg border border-tone-red/30 bg-tone-red/[0.07] px-4 py-3">
          <TriangleAlert className="mt-0.5 size-4 shrink-0 text-tone-red" />
          <div className="min-w-0 text-[13px]">
            <p className="font-medium text-tone-red">
              Last error{lead.failedStage ? ` (${lead.failedStage})` : ""} · {lead.attempts} attempt{lead.attempts === 1 ? "" : "s"}
            </p>
            <p className="mt-0.5 break-words font-mono text-xs text-fg/80">{lead.lastError}</p>
            {lead.nextAttemptAt && lead.nextAttemptAt.getTime() > Date.now() ? (
              <p className="mt-1 text-xs text-muted">
                Next retry <RelativeTime value={lead.nextAttemptAt} />
              </p>
            ) : null}
          </div>
        </div>
      ) : null}

      <Card className="mb-4">
        <div className="grid gap-4 px-4 py-3 lg:grid-cols-[auto_auto_1fr]">
          <div>
            <p className="label mb-2">Run for this lead</p>
            <LeadRunButtons leadId={lead.id} status={lead.status} products={products} />
          </div>
          <div className="lg:border-l lg:border-border lg:pl-4">
            <p className="label mb-2">Status</p>
            <LeadStatusButtons leadId={lead.id} status={lead.status} />
          </div>
          <div className="lg:border-l lg:border-border lg:pl-4">
            <p className="label mb-2">Danger zone</p>
            <LeadDangerButtons leadId={lead.id} status={lead.status} domain={lead.domain} />
          </div>
        </div>
      </Card>

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-3">
        <div className="flex flex-col gap-4">
          <BusinessPanel lead={lead} campaign={campaign} />
          <EmailsPanel lead={lead} />
          <Card>
            <CardHeader title="Notes" />
            <div className="px-4 py-3">
              <NotesForm leadId={lead.id} notes={lead.notes} />
            </div>
          </Card>
        </div>
        <div className="flex flex-col gap-4">
          {products ? null : <DemoPanel lead={lead} />}
          <ContactFormPanel form={lead.contactForm ?? null} />
          {products ? null : <BrandingPanel branding={lead.branding ?? null} />}
        </div>
        <div className="flex flex-col gap-4">
          <TimelinePanel events={events} />
        </div>
      </div>

      <div className="mt-4">
        <MessagesPanel messages={messages} />
      </div>
    </>
  );
}
