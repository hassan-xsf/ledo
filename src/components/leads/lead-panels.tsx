import { ArrowRight, CircleAlert, ExternalLink, FileText, ShieldAlert, Star } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "@/components/cn";
import { ensureUrl, formatDateTime, hostOf, humanize } from "@/components/format";
import { Card, CardHeader, DefRow } from "@/components/ui/card";
import { CopyButton } from "@/components/ui/copy-button";
import { EmptyState, Expandable, Pre } from "@/components/ui/misc";
import { RelativeTime } from "@/components/ui/relative-time";
import { DryRunBadge, GeneratedByBadge, OutreachStatusPill, Pill, StatusPill } from "@/components/ui/status-pill";
import type { Campaign, Lead, LeadEvent, OutreachMessage } from "@/db/schema";
import type { Branding, ContactForm } from "@/lib/types";

const Mono = ({ children, className }: { children: ReactNode; className?: string }) => (
  <span className={cn("font-mono text-xs", className)}>{children}</span>
);

function When({ value }: { value: Date | null }) {
  if (!value) return <span className="text-subtle">—</span>;
  return (
    <span className="inline-flex flex-wrap items-baseline gap-x-2">
      <span className="num text-xs">{formatDateTime(value)}</span>
      <RelativeTime value={value} className="text-2xs text-subtle" />
    </span>
  );
}

export function BusinessPanel({ lead, campaign }: { lead: Lead; campaign: Campaign | null }) {
  return (
    <Card>
      <CardHeader title="Business" />
      <dl className="divide-y divide-border/50 px-4 py-1">
        <DefRow label="Website">
          <a href={ensureUrl(lead.websiteUrl)} target="_blank" rel="noreferrer noopener" className="inline-flex max-w-full items-center gap-1 break-all font-mono text-xs text-accent hover:underline">
            {lead.websiteUrl}
            <ExternalLink className="size-3" />
          </a>
        </DefRow>
        <DefRow label="Domain">
          <span className="inline-flex items-center gap-1">
            <Mono>{lead.domain}</Mono>
            <CopyButton value={lead.domain} />
          </span>
        </DefRow>
        <DefRow label="Phone">{lead.phone ? <Mono>{lead.phone}</Mono> : <span className="text-subtle">—</span>}</DefRow>
        <DefRow label="Address">{lead.address ?? <span className="text-subtle">—</span>}</DefRow>
        <DefRow label="Niche">{lead.niche ?? <span className="text-subtle">—</span>}</DefRow>
        <DefRow label="Campaign">
          {campaign ? (
            <a href={`/campaigns?edit=${campaign.id}`} className="hover:underline">
              {campaign.name}
            </a>
          ) : (
            <span className="text-subtle">None</span>
          )}
        </DefRow>
        <DefRow label="Rating">
          {lead.rating != null ? (
            <span className="inline-flex items-center gap-1">
              <Star className="size-3 text-tone-amber" />
              <span className="num text-xs">{lead.rating.toFixed(1)}</span>
              {lead.reviewCount != null ? <span className="text-xs text-subtle">({lead.reviewCount} reviews)</span> : null}
            </span>
          ) : (
            <span className="text-subtle">—</span>
          )}
        </DefRow>
        <DefRow label="Source">
          <Mono className="text-muted">
            {lead.source}
            {lead.externalId ? ` · ${lead.externalId}` : ""}
          </Mono>
        </DefRow>
        <DefRow label="Discovered">
          <When value={lead.createdAt} />
        </DefRow>
        <DefRow label="Scraped">
          <When value={lead.scrapedAt} />
        </DefRow>
        <DefRow label="Site audit">
          {lead.siteAudit ? (
            <div className="text-xs">
              <span className="num font-medium">{lead.siteAudit.score}</span>
              <span className="text-subtle">/100 needs a redesign</span>
              {lead.siteAudit.issues.length ? (
                <ul className="mt-1 list-disc pl-4 text-muted">
                  {lead.siteAudit.issues.map((i) => (
                    <li key={i.code}>
                      {i.text} <span className="num text-subtle">+{i.weight}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="mt-1 text-subtle">No problems found; the site looks fine.</p>
              )}
            </div>
          ) : (
            <span className="text-subtle">Not audited</span>
          )}
        </DefRow>
      </dl>
    </Card>
  );
}

export function EmailsPanel({ lead }: { lead: Lead }) {
  const emails = lead.emails ?? [];
  return (
    <Card>
      <CardHeader title="Emails" description={emails.length ? `${emails.length} found on the site` : undefined} />
      {emails.length === 0 ? (
        <p className="px-4 py-3 text-xs text-subtle">{lead.scrapedAt ? "No email addresses found on the site." : "Not scraped yet."}</p>
      ) : (
        <ul className="divide-y divide-border/50">
          {emails.map((e) => {
            const primary = e === lead.primaryEmail;
            return (
              <li key={e} className={cn("flex items-center justify-between gap-2 px-4 py-2", primary && "bg-accent/[0.06]")}>
                <span className={cn("truncate font-mono text-xs", primary ? "text-fg" : "text-muted")}>{e}</span>
                <span className="flex shrink-0 items-center gap-1.5">
                  {primary ? <Pill tone="indigo" dot={false}>Primary</Pill> : null}
                  <CopyButton value={e} />
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}

export function ContactFormPanel({ form }: { form: ContactForm | null }) {
  return (
    <Card>
      <CardHeader
        title="Contact form"
        actions={
          form ? (
            form.hasCaptcha ? (
              <Pill tone="amber" title={form.captchaType}>
                <ShieldAlert className="size-3" />
                Captcha{form.captchaType ? `: ${form.captchaType}` : ""}
              </Pill>
            ) : (
              <Pill tone="green">No captcha</Pill>
            )
          ) : null
        }
      />
      {!form ? (
        <p className="px-4 py-3 text-xs text-subtle">No contact form found.</p>
      ) : (
        <>
          <dl className="divide-y divide-border/50 px-4 py-1">
            <DefRow label="Page">
              <a href={form.pageUrl} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-1 font-mono text-xs text-accent hover:underline">
                <span className="truncate">{form.pageUrl.replace(/^https?:\/\//, "")}</span>
                <ExternalLink className="size-3 shrink-0" />
              </a>
            </DefRow>
            <DefRow label="Form">
              <Mono className="text-muted">
                {(form.method ?? "get").toUpperCase()} {form.action ?? "(same page)"}
              </Mono>
            </DefRow>
            <DefRow label="Selector">
              <Mono className="break-all text-muted">{form.selector}</Mono>
            </DefRow>
          </dl>
          <div className="overflow-x-auto border-t border-border">
            <table className="table-base">
              <thead>
                <tr>
                  <th>Field</th>
                  <th>Role</th>
                  <th>Type</th>
                  <th className="text-right">Req.</th>
                </tr>
              </thead>
              <tbody>
                {form.fields.map((f) => (
                  <tr key={f.selector}>
                    <td className="max-w-[180px]">
                      <span className="block truncate text-xs" title={f.selector}>
                        {f.label || f.name || f.selector}
                      </span>
                    </td>
                    <td>
                      <span className={cn("text-xs", f.role === "unknown" ? "text-tone-amber" : "text-fg")}>{humanize(f.role)}</span>
                    </td>
                    <td>
                      <Mono className="text-muted">{f.type}</Mono>
                    </td>
                    <td className="text-right text-xs">{f.required ? <span className="text-fg">yes</span> : <span className="text-subtle">no</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </Card>
  );
}

export function BrandingPanel({ branding }: { branding: Branding | null }) {
  if (!branding) {
    return (
      <Card>
        <CardHeader title="Branding" />
        <p className="px-4 py-3 text-xs text-subtle">No branding extracted yet.</p>
      </Card>
    );
  }
  const socials = Object.entries(branding.socials ?? {});
  return (
    <Card>
      <CardHeader title="Branding" description="Lifted from the lead's site and sent to the builder" />
      <div className="flex flex-col gap-4 px-4 py-4">
        <div className="flex items-start gap-3">
          <div className="flex size-14 shrink-0 items-center justify-center overflow-hidden rounded-md border border-border bg-[repeating-conic-gradient(rgb(var(--surface-3))_0_25%,rgb(var(--surface-2))_0_50%)] bg-[length:12px_12px]">
            {branding.logoUrl || branding.faviconUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={branding.logoUrl ?? branding.faviconUrl} alt="Logo" className="max-h-full max-w-full object-contain" referrerPolicy="no-referrer" />
            ) : (
              <span className="text-2xs text-subtle">no logo</span>
            )}
          </div>
          <div className="min-w-0">
            <p className="font-medium text-fg">{branding.title ?? "Untitled"}</p>
            {branding.tagline ? <p className="text-xs text-muted">{branding.tagline}</p> : null}
            {branding.description ? <p className="mt-1 line-clamp-3 text-xs text-subtle">{branding.description}</p> : null}
          </div>
        </div>

        {branding.colors?.length ? (
          <div>
            <p className="label mb-1.5">Colours</p>
            <div className="flex flex-wrap gap-2">
              {branding.colors.map((c) => (
                <span key={c} className="inline-flex items-center gap-1.5 rounded-md border border-border bg-surface-2 py-0.5 pl-0.5 pr-2">
                  <span className="size-5 rounded border border-white/10" style={{ background: c }} />
                  <Mono className="text-muted">{c}</Mono>
                </span>
              ))}
            </div>
          </div>
        ) : null}

        {branding.fonts?.length ? (
          <div>
            <p className="label mb-1.5">Fonts</p>
            <p className="text-xs text-fg">{branding.fonts.join(", ")}</p>
          </div>
        ) : null}

        {branding.services?.length ? (
          <div>
            <p className="label mb-1.5">Services</p>
            <div className="flex flex-wrap gap-1.5">
              {branding.services.map((s) => (
                <span key={s} className="rounded border border-border bg-surface-2 px-1.5 py-0.5 text-xs text-muted">
                  {s}
                </span>
              ))}
            </div>
          </div>
        ) : null}

        {socials.length ? (
          <div>
            <p className="label mb-1.5">Socials</p>
            <ul className="flex flex-col gap-1">
              {socials.map(([name, url]) => (
                <li key={name} className="flex items-center gap-2 text-xs">
                  <span className="w-20 shrink-0 capitalize text-muted">{name}</span>
                  <a href={url} target="_blank" rel="noreferrer noopener" className="truncate font-mono text-accent hover:underline">
                    {url.replace(/^https?:\/\/(www\.)?/, "")}
                  </a>
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        {branding.images?.length ? (
          <div>
            <p className="label mb-1.5">Images ({branding.images.length})</p>
            <div className="grid grid-cols-4 gap-1.5">
              {branding.images.slice(0, 8).map((src) => (
                <a key={src} href={src} target="_blank" rel="noreferrer noopener" className="block aspect-video overflow-hidden rounded border border-border bg-surface-2">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={src} alt="" loading="lazy" referrerPolicy="no-referrer" className="size-full object-cover" />
                </a>
              ))}
            </div>
          </div>
        ) : null}

        {branding.textSample ? (
          <Expandable summary="Homepage text sample" className="text-xs">
            <Pre>{branding.textSample}</Pre>
          </Expandable>
        ) : null}
      </div>
    </Card>
  );
}

export function DemoPanel({ lead }: { lead: Lead }) {
  return (
    <Card>
      <CardHeader title="Demo site" />
      <dl className="divide-y divide-border/50 px-4 py-1">
        <DefRow label="URL">
          {lead.demoUrl ? (
            <span className="inline-flex items-center gap-1">
              <a href={lead.demoUrl} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-1 font-mono text-xs text-tone-teal hover:underline">
                {hostOf(lead.demoUrl)}
                <ExternalLink className="size-3" />
              </a>
              <CopyButton value={lead.demoUrl} />
            </span>
          ) : (
            <span className="text-subtle">Not built yet</span>
          )}
        </DefRow>
        <DefRow label="Slug">{lead.demoSlug ? <Mono>{lead.demoSlug}</Mono> : <span className="text-subtle">—</span>}</DefRow>
        <DefRow label="Builder job">
          {lead.builderJobId ? (
            <span className="inline-flex items-center gap-1">
              <Mono className="break-all">{lead.builderJobId}</Mono>
              <CopyButton value={lead.builderJobId} />
            </span>
          ) : (
            <span className="text-subtle">—</span>
          )}
        </DefRow>
        <DefRow label="Requested">
          <When value={lead.demoRequestedAt} />
        </DefRow>
        <DefRow label="Ready">
          <When value={lead.demoReadyAt} />
        </DefRow>
        <DefRow label="Contacted">
          <span className="inline-flex items-center gap-2">
            <When value={lead.contactedAt} />
            {lead.contactMethod ? <Pill dot={false}>{lead.contactMethod}</Pill> : null}
          </span>
        </DefRow>
      </dl>
    </Card>
  );
}

export function MessagesPanel({ messages }: { messages: OutreachMessage[] }) {
  return (
    <Card>
      <CardHeader title="Outreach messages" description={messages.length ? `${messages.length} attempt${messages.length === 1 ? "" : "s"}` : undefined} />
      {messages.length === 0 ? (
        <EmptyState className="py-8" icon={<FileText />} title="No outreach yet" description="Messages appear here when the outreach job submits the form or sends an email." />
      ) : (
        <div className="overflow-x-auto">
          <table className="table-base min-w-[760px]">
            <thead>
              <tr>
                <th>Channel</th>
                <th>Status</th>
                <th>Recipient</th>
                <th>Subject / body</th>
                <th className="text-right">Sent</th>
              </tr>
            </thead>
            <tbody>
              {messages.map((m) => (
                <tr key={m.id} className="align-top">
                  <td className="align-top">
                    <span className="text-xs capitalize">{m.channel}</span>
                  </td>
                  <td className="align-top">
                    <div className="flex flex-col items-start gap-1">
                      <OutreachStatusPill status={m.status} />
                      {m.dryRun ? <DryRunBadge /> : null}
                      <GeneratedByBadge value={m.generatedBy} />
                    </div>
                  </td>
                  <td className="max-w-[200px] align-top">
                    <span className="block truncate font-mono text-xs text-muted" title={m.recipient ?? undefined}>
                      {m.recipient ?? "—"}
                    </span>
                  </td>
                  <td className="max-w-[420px] align-top">
                    <Expandable summary={<span className="text-xs text-fg">{m.subject || "(no subject)"}</span>}>
                      <Pre>{m.body}</Pre>
                      {m.providerMessageId ? <p className="mt-1.5 font-mono text-2xs text-subtle">id {m.providerMessageId}</p> : null}
                      {m.screenshotPath ? (
                        <p className="mt-1.5 flex items-center gap-1 text-2xs text-subtle">
                          Screenshot <span className="font-mono text-muted">{m.screenshotPath}</span>
                          <CopyButton value={m.screenshotPath} />
                        </p>
                      ) : null}
                    </Expandable>
                    {m.error ? (
                      <p className="mt-1 flex items-start gap-1 text-xs text-tone-red">
                        <CircleAlert className="mt-0.5 size-3 shrink-0" />
                        <span className="break-words">{m.error}</span>
                      </p>
                    ) : null}
                  </td>
                  <td className="whitespace-nowrap text-right align-top text-xs text-muted">
                    <RelativeTime value={m.sentAt ?? m.createdAt} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

export function TimelinePanel({ events }: { events: LeadEvent[] }) {
  return (
    <Card>
      <CardHeader title="Timeline" description={`${events.length} event${events.length === 1 ? "" : "s"}, newest first`} />
      {events.length === 0 ? (
        <p className="px-4 py-3 text-xs text-subtle">No events recorded.</p>
      ) : (
        <ol className="relative px-4 py-3">
          {events.map((e, i) => {
            const isError = e.type === "error" || e.toStatus === "failed";
            return (
              <li key={e.id} className="relative flex gap-3 pb-4 last:pb-0">
                {i < events.length - 1 ? <span className="absolute left-[5px] top-3 h-full w-px bg-border" aria-hidden /> : null}
                <span
                  className={cn(
                    "relative mt-1.5 size-[11px] shrink-0 rounded-full border-2 border-surface",
                    isError ? "bg-tone-red" : e.toStatus ? "bg-accent"
                      : e.type === "demo_viewed" && !e.data?.likelyBot ? "bg-tone-green" : "bg-border-strong",
                  )}
                  aria-hidden
                />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="font-mono text-2xs uppercase tracking-wider text-subtle">{e.stage}</span>
                    <span className="font-mono text-2xs text-subtle">·</span>
                    <span className={cn("font-mono text-2xs", isError ? "text-tone-red" : "text-muted")}>{e.type}</span>
                    {e.toStatus ? (
                      <span className="flex items-center gap-1">
                        {e.fromStatus ? <StatusPill status={e.fromStatus} /> : null}
                        {e.fromStatus ? <ArrowRight className="size-3 text-subtle" /> : null}
                        <StatusPill status={e.toStatus} />
                      </span>
                    ) : null}
                    <span className="num ml-auto text-2xs text-subtle" title={e.createdAt.toISOString()}>
                      {formatDateTime(e.createdAt)}
                    </span>
                  </div>
                  <p className={cn("mt-1 break-words text-xs", isError ? "text-tone-red/90" : "text-fg/90")}>{e.message}</p>
                  {e.data && Object.keys(e.data).length ? (
                    <Expandable summary={<span className="text-2xs">data</span>} className="mt-1">
                      <Pre className="text-2xs">{JSON.stringify(e.data, null, 2)}</Pre>
                    </Expandable>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </Card>
  );
}
