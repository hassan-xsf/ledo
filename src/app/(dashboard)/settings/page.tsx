import type { Metadata } from "next";
import type { ReactNode } from "react";
import Link from "next/link";
import { AtSign, Ban, Boxes, Megaphone, CalendarClock, FileText, Gauge, KeyRound, Mail, MessageSquareText, Plug, Puzzle, Send, Sparkles, UserRound } from "lucide-react";
import { formatNumber, humanize } from "@/components/format";
import { ProviderChoicesForm, ProviderKeysForm, SchedulesForm } from "@/components/settings/provider-settings";
import { AiSettingsForm, ExtensionForm, LimitsForm, NichesForm, OfferForm, SenderForm, SuppressionManager, TestEmailForm } from "@/components/settings/settings-forms";
import { SocialRulesForm, SocialTemplatesForm, SourceForm, SourceRowActions } from "@/components/settings/social-settings";
import { TemplateEditor } from "@/components/settings/template-editor";
import { Card, CardHeader } from "@/components/ui/card";
import { LinkTabs, PageHeader } from "@/components/ui/misc";
import { RelativeTime } from "@/components/ui/relative-time";
import { DryRunBadge, Pill } from "@/components/ui/status-pill";
import { DEMO_JOBS, JOBS, effectiveSchedule } from "@/lib/pipeline/registry";
import { describeCron } from "@/lib/queries/cron";
import { listSuppressions } from "@/lib/queries/outreach";
import { listSocialSources } from "@/lib/queries/social";
import { getSetting, getSettings } from "@/lib/settings";
import { JOB_NAMES } from "@/lib/types";
import { providerStatuses } from "@/providers";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Settings" };

const SECTIONS = [
  ["offer", "Offer"],
  ["sender", "Sender"],
  ["niches", "Niches"],
  ["ai", "AI"],
  ["email-template", "Email template"],
  ["form-template", "Form template"],
  ["follow-up-template", "Follow-up"],
  ["limits", "Limits"],
  ["suppression", "Suppression list"],
  ["test-email", "Test email"],
] as const;

function Section({ id, title, description, icon, children, actions }: { id: string; title: string; description: ReactNode; icon: ReactNode; children: ReactNode; actions?: ReactNode }) {
  return (
    <Card id={id} className="scroll-mt-6">
      <CardHeader title={title} description={description} icon={icon} actions={actions} />
      <div className="px-4 py-4">{children}</div>
    </Card>
  );
}

const TABS = [
  ["general", "General"],
  ["social", "Social leads"],
  ["providers", "Providers"],
  ["schedules", "Schedules"],
] as const;
type Tab = (typeof TABS)[number][0];

export default async function SettingsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const tab: Tab = TABS.some(([k]) => k === sp.tab) ? (sp.tab as Tab) : "general";
  const tabs = (
    <LinkTabs
      className="-mt-1 mb-4"
      items={TABS.map(([key, label]) => ({ key, label, href: key === "general" ? "/settings" : `/settings?tab=${key}` }))}
      active={tab}
    />
  );
  if (tab === "social") return <SocialTab tabs={tabs} editId={Number(sp.edit) || null} />;
  if (tab === "providers") return <ProvidersTab tabs={tabs} />;
  if (tab === "schedules") return <SchedulesTab tabs={tabs} />;

  const [settings, suppressionList] = await Promise.all([getSettings(), listSuppressions()]);
  const { sender } = settings;
  const products = settings.offer.mode === "products";
  /** Website-demo templates only apply in websites mode. */
  const WEBSITE_ONLY = new Set(["email-template", "form-template", "follow-up-template"]);
  const appUrl = (process.env.APP_URL ?? "http://localhost:3000").replace(/\/$/, "");
  const dryRun = process.env.OUTREACH_DRY_RUN !== "false";
  const aiStatus = process.env.AI_MOCK !== "false" ? "AI: mock" : process.env.AI_ENDPOINT ? "AI: TheFreeLLM" : `AI: ${process.env.AI_MODEL || "default"}`;
  const sample: Record<string, string> = {
    firstName: "Maria",
    businessName: "Sophora Landscape & Design",
    demoUrl: "https://sophora-landscape-demo.kyne.dev",
    niche: "landscaping",
    city: "Austin",
    senderName: sender.name,
    senderCompany: sender.company,
    senderEmail: sender.email,
    senderWhatsapp: sender.whatsapp,
    unsubscribeUrl: `${appUrl}/u/sample-token`,
  };

  return (
    <>
      <PageHeader title="Settings" description="Sender identity, message templates, pacing limits and who must never be contacted." />
      {tabs}

      <nav aria-label="Settings sections" className="-mt-1 mb-4 flex gap-1 overflow-x-auto">
        {SECTIONS.filter(([id]) => !products || !WEBSITE_ONLY.has(id)).map(([id, label]) => (
          <a key={id} href={`#${id}`} className="shrink-0 rounded-md px-2.5 py-1.5 text-xs text-muted hover:bg-surface-2 hover:text-fg">
            {label}
          </a>
        ))}
      </nav>

      <div className="flex flex-col gap-4">
        <Section
          id="offer"
          title="Offer"
          icon={<Megaphone />}
          description={
            products
              ? "What outreach sells. Products mode: no demo sites are built, and the website templates and build settings are hidden. Switch to websites to bring them back."
              : "What outreach sells. Websites mode: a demo site is built for every lead and pitched with the templates below."
          }
        >
          <OfferForm offer={settings.offer} />
        </Section>

        <Section id="sender" title="Sender profile" icon={<UserRound />} description="Who the pitch comes from. Used in templates and to fill contact forms.">
          <SenderForm sender={sender} />
        </Section>

        <Section
          id="niches"
          title="Niches"
          icon={<Boxes />}
          description={
            products
              ? "Who Ledo looks for. Campaigns and social qualification stick to this list."
              : "What the website builder has themes for right now. Add a niche once Kyne Studio supports it; campaigns outside this list are skipped."
          }
        >
          <NichesForm niches={settings.niches} products={products} />
        </Section>

        <Section id="extension" title="Chrome extension" icon={<Puzzle />} description="The team's side panel for recreating sites and copying messages (EXTENSION.md). Interns sign in with their TEAM_USERS login.">
          <ExtensionForm extension={settings.extension} />
        </Section>

        <Section
          id="ai"
          title="AI"
          icon={<Sparkles />}
          description={products ? "The personal first line of social DMs, and smarter contact-form handling." : "Personalised pitches and smarter contact-form handling. The templates below are the fallback."}
          actions={
            <span
              className="rounded border border-border-strong bg-surface-2 px-1.5 py-0.5 font-mono text-2xs text-muted"
              title="Set by AI_MOCK and AI_MODEL in the environment"
            >
              {aiStatus}
            </span>
          }
        >
          <AiSettingsForm ai={settings.ai} products={products} />
        </Section>

        {products ? null : (
          <>
        <Section id="email-template" title="Email template" icon={<Mail />} description="Sent when there is no usable contact form, or as the fallback after a form fails.">
          <TemplateEditor settingKey="emailTemplate" subject={settings.emailTemplate.subject} body={settings.emailTemplate.body} sample={sample} />
        </Section>

        <Section
          id="form-template"
          title="Contact form template"
          icon={<FileText />}
          description="Shorter copy typed into the lead's own contact form. No unsubscribe link."
        >
          <TemplateEditor
            settingKey="formTemplate"
            subject={settings.formTemplate.subject}
            body={settings.formTemplate.body}
            sample={sample}
            hideKeys={["unsubscribeUrl"]}
          />
        </Section>

        <Section
          id="follow-up-template"
          title="Demo-view follow-up"
          icon={<Mail />}
          description="One email, about 2 hours after a lead really opens their demo, in the first email's thread (Re: its subject; this subject is used when there wasn't one)."
        >
          <TemplateEditor settingKey="followUpTemplate" subject={settings.followUpTemplate.subject} body={settings.followUpTemplate.body} sample={sample} />
        </Section>
          </>
        )}

        <Section id="limits" title="Limits" icon={<Gauge />} description="Pacing for each job. Lower numbers mean slower, safer runs.">
          <LimitsForm limits={settings.limits} products={products} />
        </Section>

        <Section
          id="suppression"
          title="Suppression list"
          icon={<Ban />}
          description="Emails and domains that are never contacted. Outreach checks this list before every send."
          actions={<span className="num text-xs text-muted">{suppressionList.length}</span>}
        >
          <SuppressionManager items={suppressionList} />
        </Section>

        <Section
          id="test-email"
          title="Send test email"
          icon={<Send />}
          description="Verifies the SMTP login and sends a short test message, to check delivery before going live."
          actions={dryRun ? <DryRunBadge className="opacity-80" /> : null}
        >
          <TestEmailForm defaultTo={sender.email} />
          <p className="mt-2 text-2xs text-subtle">Test emails always send for real, even while outreach is in dry-run mode.</p>
        </Section>
      </div>
    </>
  );
}

async function SocialTab({ tabs, editId }: { tabs: ReactNode; editId: number | null }) {
  const [settings, sources] = await Promise.all([getSettings(), listSocialSources()]);
  const editing = sources.find((s) => s.id === editId) ?? null;
  return (
    <>
      <PageHeader title="Settings" description="Where social leads come from, who to keep, and what the interns send." />
      {tabs}
      <div className="flex flex-col gap-4">
        <Section
          id="sources"
          title="Sources"
          icon={<AtSign />}
          description="Seeds for the social-discover job. Every qualified lead also seeds lookalikes."
          actions={<span className="num text-xs text-muted">{sources.filter((s) => s.active).length}/{sources.length} active</span>}
        >
          {sources.length ? (
            <div className="mb-5 overflow-x-auto rounded-md border border-border">
              <table className="table-base min-w-[860px]">
                <thead>
                  <tr>
                    <th>Source</th>
                    <th>Keywords / accounts</th>
                    <th className="text-right">Leads</th>
                    <th className="text-right">Qualified</th>
                    <th className="text-right">Contacted</th>
                    <th>Last run</th>
                    <th>
                      <span className="sr-only">Actions</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {sources.map((s) => (
                    <tr key={s.id} className="align-top">
                      <td className="max-w-[220px]">
                        <Link href={`/settings?tab=social&edit=${s.id}#source-form`} className="text-[13px] font-medium hover:underline">
                          {s.name}
                        </Link>
                        <span className="block text-2xs text-subtle">
                          {humanize(s.type)} · {s.platform}
                          {s.city || s.country ? ` · ${[s.city, s.country].filter(Boolean).join(", ")}` : ""}
                          {s.niche ? ` · ${s.niche}` : ""}
                        </span>
                      </td>
                      <td className="max-w-[260px] truncate font-mono text-2xs text-muted">{(s.type === "accounts" ? s.accounts : s.keywords).join(", ")}</td>
                      <td className="num text-right text-xs">
                        <Link href={`/social?tab=all&source=${s.id}`} className="hover:underline">
                          {formatNumber(s.leads)}
                        </Link>
                      </td>
                      <td className="num text-right text-xs">{formatNumber(s.qualified)}</td>
                      <td className="num text-right text-xs">{formatNumber(s.contacted)}</td>
                      <td className="max-w-[220px] text-xs text-muted">
                        <RelativeTime value={s.lastRunAt} />
                        {s.lastError ? (
                          <span className="block truncate text-2xs text-tone-red" title={s.lastError}>
                            {s.lastError}
                          </span>
                        ) : null}
                      </td>
                      <td>
                        <SourceRowActions source={s} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
          <div id="source-form" className="scroll-mt-6">
            <div className="mb-3 flex items-center gap-2">
              <h3 className="text-[13px] font-semibold">{editing ? `Edit "${editing.name}"` : "New source"}</h3>
              {editing ? (
                <Link href="/settings?tab=social#source-form" className="text-2xs text-subtle hover:text-fg">
                  cancel
                </Link>
              ) : null}
            </div>
            <SourceForm key={editing?.id ?? "new"} source={editing} />
          </div>
        </Section>

        <Section id="rules" title="Qualification and pace" icon={<Gauge />} description="Rules run first (free), then the AI pass. The first failed check is stored as the reject reason.">
          <SocialRulesForm social={settings.social} products={settings.offer.mode === "products"} />
        </Section>

        {settings.offer.mode === "products" ? (
          <Section id="messages" title="Messages" icon={<MessageSquareText />} description="Products mode: DMs are pitch A or B with an AI first line, Facebook leads get the comment.">
            <p className="text-[13px] text-muted">
              Edit the pitches in{" "}
              <Link href="/settings#offer" className="text-fg underline">
                General → Offer
              </Link>
              . The website-demo drafts come back when the offer is switched to websites.
            </p>
          </Section>
        ) : (
          <Section id="messages" title="Messages" icon={<MessageSquareText />} description="Drafts per channel. The intern can edit before sending; Ledo stores what was actually sent.">
            <SocialTemplatesForm templates={settings.socialTemplates} />
          </Section>
        )}
      </div>
    </>
  );
}

async function ProvidersTab({ tabs }: { tabs: ReactNode }) {
  const [settings, statuses] = await Promise.all([getSettings(), providerStatuses()]);
  return (
    <>
      <PageHeader title="Settings" description="Every external service Ledo uses, what it costs and this month's usage." />
      {tabs}
      <div className="flex flex-col gap-4">
        <Section id="catalog" title="Providers" icon={<Plug />} description="Code lives in src/providers. Usage counts from the 1st of the month (UTC).">
          <div className="overflow-x-auto rounded-md border border-border">
            <table className="table-base min-w-[860px]">
              <thead>
                <tr>
                  <th>Provider</th>
                  <th>Used for</th>
                  <th>Cost</th>
                  <th>Status</th>
                  <th className="text-right">This month</th>
                </tr>
              </thead>
              <tbody>
                {statuses.map((p) => (
                  <tr key={p.id} className="align-top">
                    <td className="text-[13px] font-medium">
                      {p.signup ? (
                        <a href={p.signup} target="_blank" rel="noreferrer" className="hover:underline">
                          {p.name}
                        </a>
                      ) : (
                        p.name
                      )}
                      {p.env ? <span className="block font-mono text-2xs text-subtle">{p.env.join(", ")}</span> : null}
                    </td>
                    <td className="max-w-[260px] text-xs text-muted">{p.usedFor}</td>
                    <td className="max-w-[240px] text-xs text-muted">{p.cost}</td>
                    <td>{p.configured ? <Pill tone="green">Ready</Pill> : <Pill tone="neutral">Not set</Pill>}</td>
                    <td className="num text-right text-xs text-muted">
                      {p.usageIds.length ? (
                        <>
                          {formatNumber(p.month.calls)} calls
                          {p.month.costUsd ? <span className="block text-fg">${p.month.costUsd.toFixed(2)}</span> : null}
                        </>
                      ) : (
                        "-"
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Section>
        <Section id="choices" title="Which provider does what" icon={<Gauge />} description="Budgets stop jobs before they spend more than you want.">
          <ProviderChoicesForm providers={settings.providers} />
        </Section>
        <Section id="keys" title="API keys" icon={<KeyRound />} description="Saved here, the worker picks them up on its next run without a restart.">
          <ProviderKeysForm providers={statuses} />
        </Section>
      </div>
    </>
  );
}

async function SchedulesTab({ tabs }: { tabs: ReactNode }) {
  const [schedules, enabled, offer] = await Promise.all([getSetting("schedules"), getSetting("jobsEnabled"), getSetting("offer")]);
  const rows = JOB_NAMES.filter((name) => offer.mode === "websites" || !DEMO_JOBS.includes(name)).map((name) => {
    const schedule = effectiveSchedule(name, schedules);
    return {
      name,
      label: JOBS[name].label,
      description: JOBS[name].description,
      defaultSchedule: JOBS[name].schedule,
      schedule,
      scheduleText: describeCron(schedule),
      enabled: enabled[name] !== false,
    };
  });
  return (
    <>
      <PageHeader title="Settings" description="When each cron job runs. Disabled jobs are skipped by cron but can still be run from the Jobs page." />
      {tabs}
      <Section id="schedules" title="Schedules" icon={<CalendarClock />} description="Saved schedules override CRON_<JOB>_SCHEDULE and the defaults.">
        <SchedulesForm rows={rows} />
      </Section>
    </>
  );
}
