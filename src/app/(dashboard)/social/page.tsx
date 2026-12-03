import type { Metadata } from "next";
import Link from "next/link";
import { AtSign, CircleAlert, Plus, RotateCcw, Search, Users } from "lucide-react";
import { cn } from "@/components/cn";
import { formatNumber, humanize } from "@/components/format";
import { QueueRow, type QueueLead, type QueueMode } from "@/components/social/queue-row";
import { ActionForm, SubmitButton } from "@/components/ui/action-form";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Field, Input, Select, Textarea } from "@/components/ui/input";
import { EmptyState, Expandable, LinkTabs, PageHeader, TableWrap, type TabItem } from "@/components/ui/misc";
import { Pagination } from "@/components/ui/pagination";
import { RelativeTime } from "@/components/ui/relative-time";
import { Pill } from "@/components/ui/status-pill";
import { SOCIAL_STATUS_TONE } from "@/components/tones";
import { addSocialAccounts, requalifySocialLead } from "@/app/actions/social";
import type { SocialLead } from "@/db/schema";
import { currentUser } from "@/lib/current-user";
import {
  SOCIAL_PAGE_SIZE,
  lastMessages,
  listQueue,
  listSocialLeads,
  listSocialSources,
  parseSocialFilters,
  queueCounts,
  recentEvents,
  contactedTodayByPlatform,
  sentToday,
  socialStatusCounts,
  type QueueTab,
} from "@/lib/queries/social";
import { OFFER_URL } from "@/lib/offer";
import { getSettings } from "@/lib/settings";
import { renderSocial } from "@/lib/social/draft";
import { viewFollowUpDraft, viewFollowUpDue } from "@/lib/social/sent";
import { SOCIAL_STATUSES, type SocialChannel } from "@/lib/types";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Social leads" };

const TABS = ["send", "followups", "waiting", "replied", "all"] as const;
type Tab = (typeof TABS)[number];

function href(params: Record<string, string | number | undefined>) {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== "") qs.set(k, String(v));
  const s = qs.toString();
  return s ? `/social?${s}` : "/social";
}

function toQueueLead(l: SocialLead, reply?: QueueLead["reply"]): QueueLead {
  return {
    id: l.id,
    platform: l.platform,
    handle: l.handle,
    whatsapp: l.whatsapp,
    facebookPage: l.facebookPage,
    businessEmail: l.businessEmail,
    displayName: l.displayName,
    bio: l.bio,
    category: l.category,
    followers: l.followers,
    lastPostAt: l.lastPostAt,
    linkType: l.linkType,
    externalUrls: l.externalUrls,
    painScore: l.painScore,
    pain: l.pain,
    products: l.ai?.products ?? [],
    foundVia: l.foundVia,
    channel: (l.channel ?? "instagram") as SocialChannel,
    // Products mode: the "demo" is our offer page, not theirs; the row shows no demo line.
    demoUrl: l.demoUrl === OFFER_URL ? null : l.demoUrl,
    demoVideoUrl: l.demoVideoUrl,
    demoViewedAt: l.demoViewedAt,
    contactedAt: l.contactedAt,
    contactedBy: l.contactedBy,
    followUps: l.followUps,
    claimedBy: l.claimedBy,
    reply: reply ?? null,
  };
}

export default async function SocialPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const tab: Tab = (TABS as readonly string[]).includes(String(sp.tab)) ? (sp.tab as Tab) : "send";
  const [user, settings] = await Promise.all([currentUser(), getSettings()]);
  const target = settings.social.dailySendTarget;
  const [counts, today, byPlatform] = await Promise.all([
    queueCounts(user.name, settings.social.claimMinutes, target),
    sentToday(user.name),
    contactedTodayByPlatform(),
  ]);

  const tabs: TabItem[] = [
    { key: "send", label: "To send", count: counts.send, href: href({ tab: "send" }), tone: "amber" },
    { key: "followups", label: "Follow-ups due", count: counts.followups, href: href({ tab: "followups" }) },
    { key: "waiting", label: "Waiting reply", count: counts.waiting, href: href({ tab: "waiting" }) },
    { key: "replied", label: "Replied", count: counts.replied, href: href({ tab: "replied" }), tone: "violet" },
    ...(user.role === "admin" ? [{ key: "all", label: "All leads", href: href({ tab: "all" }) }] : []),
  ];

  return (
    <>
      <PageHeader
        title="Social leads"
        description="Instagram and Facebook sellers with no real website. Open a row to claim it, send the message from your phone or browser, then mark it sent."
        actions={
          <div className="flex items-baseline gap-3 font-mono text-[13px] text-muted">
            <span>
              Today IG <span className="font-semibold text-fg">{byPlatform.instagram}</span> / {target} · FB{" "}
              <span className="font-semibold text-fg">{byPlatform.facebook}</span> / {target}
            </span>
            <span className="text-subtle">you {today.mine}</span>
          </div>
        }
      />

      <Card>
        <div className="flex flex-col gap-2 border-b border-border px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
          <LinkTabs items={tabs} active={tab} />
          {counts.claimedByOthers ? (
            <span className="text-2xs text-subtle">{counts.claimedByOthers} being messaged by teammates right now (hidden)</span>
          ) : null}
        </div>
        {tab === "all" && user.role === "admin" ? <AllLeads sp={sp} /> : <Queue tab={tab as QueueTab} user={user.name} />}
      </Card>
    </>
  );
}

async function Queue({ tab, user }: { tab: QueueTab; user: string }) {
  const settings = await getSettings();
  const rows = await listQueue(tab, user, settings.social.claimMinutes, settings.social.dailySendTarget);
  const ids = rows.map((r) => r.id);
  const [replies, sent] = await Promise.all([
    tab === "replied" ? lastMessages(ids, "in") : Promise.resolve(new Map()),
    tab === "waiting" ? lastMessages(ids, "out") : Promise.resolve(new Map()),
  ]);

  if (rows.length === 0) {
    const empty: Record<QueueTab, [string, string]> = {
      send: ["Nothing to send right now", settings.offer.mode === "products" ? "New leads appear here once they're qualified and their message is drafted." : "New sellers appear here once they're qualified and their store demo is built."],
      followups: ["No follow-ups due", `Follow-ups come up ${settings.social.followUpDays} days after a message with no reply.`],
      waiting: ["Nobody waiting", "Leads you've messaged show here until they reply."],
      replied: ["No replies yet", "Log replies with Got reply on a follow-up or waiting lead."],
    };
    return <EmptyState icon={<AtSign />} title={empty[tab][0]} description={empty[tab][1]} />;
  }

  return (
    <div>
      {rows.map((l) => {
        const channel = (l.channel ?? "instagram") as SocialChannel;
        const rendered = renderSocial(l, channel, tab === "followups" ? "follow_up" : "initial", settings);
        const draft = tab === "send" ? (l.draft ?? rendered.body) : tab === "waiting" ? (sent.get(l.id)?.body ?? l.draft ?? "") : viewFollowUpDue(l) ? viewFollowUpDraft(l, settings) : rendered.body;
        const mode: QueueMode = tab;
        return <QueueRow key={l.id} lead={toQueueLead(l, replies.get(l.id))} mode={mode} draft={draft} subject={rendered.subject} user={user} />;
      })}
    </div>
  );
}

async function AllLeads({ sp }: { sp: Record<string, string | string[] | undefined> }) {
  const filters = parseSocialFilters(sp);
  const [{ rows, total }, counts, sources] = await Promise.all([listSocialLeads(filters), socialStatusCounts(filters), listSocialSources()]);
  const events = await recentEvents(rows.map((r) => r.lead.id));
  const params = { tab: "all", status: filters.status, source: filters.source ? String(filters.source) : undefined, q: filters.q };
  const statusTabs: TabItem[] = [
    { key: "all", label: "Any status", count: counts.all, href: href({ ...params, status: undefined }) },
    ...SOCIAL_STATUSES.filter((s) => counts[s]).map((s) => ({
      key: s,
      label: humanize(s),
      count: counts[s],
      tone: SOCIAL_STATUS_TONE[s],
      href: href({ ...params, status: s }),
    })),
  ];

  return (
    <>
      <div className="grid gap-4 border-b border-border px-4 py-3 lg:grid-cols-[1fr_360px]">
        <div className="flex min-w-0 flex-col gap-3">
          <LinkTabs items={statusTabs} active={filters.status ?? "all"} />
          <form action="/social" method="get" className="flex flex-col gap-2 sm:flex-row sm:items-center">
            <input type="hidden" name="tab" value="all" />
            {filters.status ? <input type="hidden" name="status" value={filters.status} /> : null}
            <div className="relative sm:w-64">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-subtle" />
              <Input name="q" type="search" defaultValue={filters.q} placeholder="Handle, name or bio" aria-label="Search" className="pl-8" />
            </div>
            <Select name="source" defaultValue={filters.source ? String(filters.source) : ""} aria-label="Source" className="sm:w-56">
              <option value="">Any source</option>
              {sources.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </Select>
            <Button type="submit" size="md">
              Apply
            </Button>
          </form>
        </div>
        <Expandable summary={<span className="inline-flex items-center gap-1 text-xs"><Plus className="size-3.5" /> Add accounts by hand</span>}>
          <ActionForm action={addSocialAccounts} resetOnSuccess className="flex flex-col gap-2">
            <div className="grid grid-cols-2 gap-2">
              <Select name="platform" defaultValue="instagram" aria-label="Platform">
                <option value="instagram">Instagram</option>
                <option value="facebook">Facebook</option>
              </Select>
              <Select name="sourceId" defaultValue="" aria-label="Source">
                <option value="">No source</option>
                {sources.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </Select>
            </div>
            <Field label="Handles or profile links" htmlFor="add-handles" hint="One per line. They go through enrichment and qualification like any other lead.">
              <Textarea id="add-handles" name="handles" required className="min-h-20 font-mono text-xs" placeholder={"@noor.threads\nhttps://instagram.com/crumbandcrust.bakes"} />
            </Field>
            <div>
              <SubmitButton pendingLabel="Adding…">
                <Plus />
                Add
              </SubmitButton>
            </div>
          </ActionForm>
        </Expandable>
      </div>

      {rows.length === 0 ? (
        <EmptyState
          icon={<Users />}
          title={counts.all ? "No leads match" : "No social leads yet"}
          description={
            counts.all ? undefined : (
              <>
                Add a source in{" "}
                <Link href="/settings?tab=social" className="underline">
                  Settings → Social leads
                </Link>
                , or add accounts by hand above.
              </>
            )
          }
        />
      ) : (
        <>
          <TableWrap>
            <table className="table-base min-w-[1000px]">
              <thead>
                <tr>
                  <th>Account</th>
                  <th>Status</th>
                  <th className="text-right">Followers</th>
                  <th className="text-right">Pain</th>
                  <th>Channel</th>
                  <th>Source</th>
                  <th>Why / last event</th>
                  <th className="text-right">Updated</th>
                </tr>
              </thead>
              <tbody>
                {rows.map(({ lead: l, sourceName }) => {
                  const timeline = events.get(l.id) ?? [];
                  const why = l.rejectReason ?? (l.skipReason ? `skipped: ${humanize(l.skipReason)}` : null) ?? l.lastError;
                  return (
                    <tr key={l.id} className="align-top">
                      <td className="max-w-[220px]">
                        <a
                          href={l.platform === "instagram" ? `https://www.instagram.com/${l.handle}/` : `https://www.facebook.com/${l.handle}`}
                          target="_blank"
                          rel="noreferrer"
                          className="block truncate text-[13px] font-medium hover:underline"
                        >
                          @{l.handle}
                        </a>
                        <span className="block truncate text-2xs text-subtle">
                          {l.platform} · {l.foundVia}
                        </span>
                      </td>
                      <td>
                        <Pill tone={SOCIAL_STATUS_TONE[l.status]}>{humanize(l.status)}</Pill>
                      </td>
                      <td className="num text-right text-xs">{formatNumber(l.followers)}</td>
                      <td className="num text-right text-xs">{l.painScore ?? <span className="text-subtle">?</span>}</td>
                      <td className="text-xs text-muted">{l.channel ?? "—"}</td>
                      <td className="max-w-[160px] truncate text-xs text-muted">{sourceName ?? "—"}</td>
                      <td className="max-w-[360px] text-xs">
                        <Expandable
                          summary={
                            why ? (
                              <span className={cn("inline-flex items-center gap-1", l.status === "failed" ? "text-tone-red" : "text-muted")}>
                                {l.status === "failed" ? <CircleAlert className="size-3 shrink-0" /> : null}
                                {why}
                              </span>
                            ) : (
                              <span className="text-muted">{timeline[0]?.message ?? "—"}</span>
                            )
                          }
                        >
                          <ul className="flex flex-col gap-1 border-l border-border pl-3">
                            {timeline.map((e) => (
                              <li key={e.id} className="text-2xs text-muted">
                                <RelativeTime value={e.createdAt} className="text-subtle" /> {e.message}
                              </li>
                            ))}
                          </ul>
                          {l.demoUrl && l.demoUrl !== OFFER_URL ? (
                            <a href={l.demoUrl} target="_blank" rel="noreferrer" className="mt-2 block font-mono text-2xs text-subtle hover:text-fg">
                              {l.demoUrl}
                            </a>
                          ) : null}
                          {["rejected", "skipped", "failed", "lost"].includes(l.status) ? (
                            <ActionForm action={requalifySocialLead} className="mt-2">
                              <input type="hidden" name="id" value={l.id} />
                              <SubmitButton variant="secondary" size="xs">
                                <RotateCcw />
                                Qualify again
                              </SubmitButton>
                            </ActionForm>
                          ) : null}
                        </Expandable>
                      </td>
                      <td className="text-right text-xs text-muted">
                        <RelativeTime value={l.updatedAt} />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </TableWrap>
          <Pagination page={filters.page} pageSize={SOCIAL_PAGE_SIZE} total={total} basePath="/social" params={params} />
        </>
      )}
    </>
  );
}
