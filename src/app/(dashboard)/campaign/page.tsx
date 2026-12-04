import type { Metadata } from "next";
import Link from "next/link";
import { CalendarDays, Eye, FlaskConical, Inbox, MessageSquareReply, PlayCircle, Send, ShoppingBag, Tags, Users } from "lucide-react";
import { cn } from "@/components/cn";
import { formatDateTime, formatNumber, formatPercent } from "@/components/format";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { EmptyState, PageHeader, StatCard, TableWrap } from "@/components/ui/misc";
import { byDay, CHANNEL_LABEL, getCampaign, groupBy, respondedAt, tally, verdict, type Tally } from "@/lib/queries/campaign";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Campaign" };

const pct = (k: number, n: number) => formatPercent(k, n, 1);

function TallyCells({ t, offers }: { t: Tally; offers: boolean }) {
  const o = (n: number) => (offers ? formatNumber(n) : "—");
  return (
    <>
      <td className="num text-right">{formatNumber(t.reached)}</td>
      <td className="num text-right">{o(t.opened)}</td>
      <td className="num text-right text-muted">{offers ? pct(t.opened, t.reached) : "—"}</td>
      <td className="num text-right">{o(t.watched)}</td>
      <td className="num text-right">{formatNumber(t.responded)}</td>
      <td className="num text-right font-medium">{pct(t.responded, t.reached)}</td>
    </>
  );
}

const TALLY_HEAD = (
  <>
    <th className="text-right">Reached</th>
    <th className="text-right">Opened link</th>
    <th className="text-right">Open rate</th>
    <th className="text-right">Watched video</th>
    <th className="text-right">Responded</th>
    <th className="text-right">Response rate</th>
  </>
);

function VerdictLine({ label, v }: { label: string; v: ReturnType<typeof verdict> }) {
  return (
    <div className="flex items-baseline justify-between gap-3 rounded-md border border-border px-3 py-2">
      <span className="text-xs text-muted">{label}</span>
      <span className={cn("text-[13px] font-medium", v.sure === 95 ? "text-tone-green" : v.sure === 90 ? "text-tone-amber" : "text-fg")}>{v.text}</span>
    </div>
  );
}

export default async function CampaignPage() {
  const c = await getCampaign();
  const all = tally(c.leads);
  const A = tally(c.leads.filter((l) => l.variant === "A"));
  const B = tally(c.leads.filter((l) => l.variant === "B"));
  const byChannel = groupBy(c.leads, (l) => l.channel);
  const byNiche = groupBy(c.leads, (l) => l.niche);
  const days = byDay(c.leads);
  const responses = c.leads
    .filter((l) => respondedAt(l))
    .sort((a, b) => respondedAt(b)!.getTime() - respondedAt(a)!.getTime())
    .slice(0, 25);
  const left = c.queue.bot + c.queue.byHand + c.queue.social;
  const opened = c.leads.filter((l) => l.viewedAt).sort((a, b) => b.viewedAt!.getTime() - a.viewedAt!.getTime()).slice(0, 100);

  return (
    <>
      <PageHeader
        title="Campaign"
        description={
          c.startedAt
            ? `Quotes + posts pitch, first message sent ${formatDateTime(c.startedAt)} UTC. Pitch A (story) goes to even lead ids, B (numbered list) to odd ones.`
            : "Quotes + posts pitch. Numbers show up here once the first pitch goes out. Pitch A (story) goes to even lead ids, B (numbered list) to odd ones."
        }
      />

      {!c.offers ? (
        <p className="mb-4 rounded-md border border-tone-amber/30 bg-tone-amber/[0.07] px-3 py-2 text-xs text-tone-amber">
          Landing-page numbers (opens, video, contact forms) are off: KYNE_OFFERS_DATABASE_URL is not set or the DB did not answer.
        </p>
      ) : null}

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-6">
        <StatCard label="Reached" value={formatNumber(all.reached)} sub="businesses pitched" icon={<Users />} />
        <StatCard label="Opened link" value={c.offers ? formatNumber(all.opened) : "—"} sub={c.offers ? `${pct(all.opened, all.reached)} of reached` : "not tracked"} icon={<Eye />} />
        <StatCard label="Watched video" value={c.offers ? formatNumber(all.watched) : "—"} sub="played with sound" icon={<PlayCircle />} />
        <StatCard label="Responded" value={formatNumber(all.responded)} sub={`${pct(all.responded, all.reached)} · reply or form`} icon={<MessageSquareReply />} tone="green" />
        <StatCard label="Purchase requests" value={formatNumber(all.purchases)} sub="Purchase button or won" icon={<ShoppingBag />} tone="green" />
        <StatCard
          label="Left to send"
          value={formatNumber(left)}
          sub={`${formatNumber(c.queue.bot)} bot · ${formatNumber(c.queue.byHand)} by hand · ${formatNumber(c.queue.social)} social`}
          icon={<Send />}
        />
      </div>

      <Card className="mt-6">
        <CardHeader title="Pitch A vs B" description="Responded = replied (marked in Ledo) or sent the landing-page form. Opened = stayed on the page 2s+." icon={<FlaskConical />} />
        <CardBody className="grid gap-2 sm:grid-cols-2">
          <VerdictLine label="On responses" v={verdict({ n: A.reached, k: A.responded }, { n: B.reached, k: B.responded })} />
          <VerdictLine label="On opens" v={c.offers ? verdict({ n: A.reached, k: A.opened }, { n: B.reached, k: B.opened }) : { leader: null, sure: null, text: "Not tracked" }} />
        </CardBody>
        <TableWrap>
          <table className="table-base">
            <thead>
              <tr>
                <th>Pitch</th>
                {TALLY_HEAD}
              </tr>
            </thead>
            <tbody>
              <tr>
                <td className="font-medium">A · story</td>
                <TallyCells t={A} offers={c.offers} />
              </tr>
              <tr>
                <td className="font-medium">B · numbered list</td>
                <TallyCells t={B} offers={c.offers} />
              </tr>
            </tbody>
          </table>
        </TableWrap>
      </Card>

      {opened.length ? (
        <Card className="mt-6">
          <CardHeader title="Who opened" description="Newest first. Opened = on the page 2s+ via their own link. Times UTC." icon={<Eye />} />
          <TableWrap>
            <table className="table-base">
              <thead>
                <tr>
                  <th>Lead</th>
                  <th>Pitch</th>
                  <th>Channel</th>
                  <th>Trade</th>
                  <th className="text-right">Sent</th>
                  <th className="text-right">Opened</th>
                  <th>Watched</th>
                  <th>Form</th>
                </tr>
              </thead>
              <tbody>
                {opened.map((l) => (
                  <tr key={l.ref}>
                    <td className="max-w-56 truncate font-medium">
                      {l.kind === "website" ? <Link href={`/leads/${l.leadId}`} className="hover:underline">{l.name}</Link> : l.name}
                    </td>
                    <td>{l.variant}</td>
                    <td className="text-muted">{CHANNEL_LABEL[l.channel] ?? l.channel}</td>
                    <td className="text-muted">{l.niche}</td>
                    <td className="num text-right text-muted">{formatDateTime(l.sentAt)}</td>
                    <td className="num text-right">{formatDateTime(l.viewedAt)}</td>
                    <td>{l.watched ? "Yes" : "—"}</td>
                    <td>{l.purchase ? "Purchase" : l.formAt ? "Yes" : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        </Card>
      ) : null}

      {c.leads.length === 0 ? (
        <Card className="mt-6">
          <EmptyState icon={<Send />} title="Nothing sent yet" description="Turn the jobs on and these tables fill up as pitches go out." />
        </Card>
      ) : (
        <>
          <Card className="mt-6">
            <CardHeader title="By channel" description="Each channel split into A and B." icon={<Inbox />} />
            <TableWrap>
              <table className="table-base">
                <thead>
                  <tr>
                    <th>Channel</th>
                    <th>Pitch</th>
                    {TALLY_HEAD}
                  </tr>
                </thead>
                <tbody>
                  {byChannel.flatMap((g) =>
                    (["A", "B"] as const).map((v) => (
                      <tr key={`${g.key}-${v}`}>
                        <td className={v === "A" ? "font-medium" : "text-transparent"}>{CHANNEL_LABEL[g.key] ?? g.key}</td>
                        <td>{v}</td>
                        <TallyCells t={g[v]} offers={c.offers} />
                      </tr>
                    )),
                  )}
                </tbody>
              </table>
            </TableWrap>
          </Card>

          <Card className="mt-6">
            <CardHeader title="By trade" description="Both pitches together." icon={<Tags />} />
            <TableWrap>
              <table className="table-base">
                <thead>
                  <tr>
                    <th>Trade</th>
                    {TALLY_HEAD}
                    <th className="text-right">A / B responded</th>
                  </tr>
                </thead>
                <tbody>
                  {byNiche.map((g) => (
                    <tr key={g.key}>
                      <td className="font-medium">{g.key}</td>
                      <TallyCells t={g.all} offers={c.offers} />
                      <td className="num text-right text-muted">
                        {g.A.responded} / {g.B.responded}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableWrap>
          </Card>

          <div className="mt-6 grid gap-6 xl:grid-cols-2">
            <Card>
              <CardHeader title="By day" description="UTC days, last 14 with activity. Opens and responses count on the day they happened." icon={<CalendarDays />} />
              <TableWrap>
                <table className="table-base">
                  <thead>
                    <tr>
                      <th>Day</th>
                      <th className="text-right">Sent A</th>
                      <th className="text-right">Sent B</th>
                      <th className="text-right">Opened</th>
                      <th className="text-right">Responded</th>
                    </tr>
                  </thead>
                  <tbody>
                    {days.map((d) => (
                      <tr key={d.day}>
                        <td className="num">{d.day}</td>
                        <td className="num text-right">{d.sentA}</td>
                        <td className="num text-right">{d.sentB}</td>
                        <td className="num text-right">{c.offers ? d.opened : "—"}</td>
                        <td className="num text-right font-medium">{d.responded}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableWrap>
            </Card>

            <Card>
              <CardHeader title="Latest responses" description="Newest first." icon={<MessageSquareReply />} />
              {responses.length === 0 ? (
                <EmptyState icon={<MessageSquareReply />} title="No responses yet" description="Replies you mark in Ledo and landing-page forms show up here." />
              ) : (
                <TableWrap>
                  <table className="table-base">
                    <thead>
                      <tr>
                        <th>Lead</th>
                        <th>Pitch</th>
                        <th>Channel</th>
                        <th>How</th>
                        <th className="text-right">When (UTC)</th>
                      </tr>
                    </thead>
                    <tbody>
                      {responses.map((l) => (
                        <tr key={l.ref}>
                          <td className="max-w-48 truncate font-medium">
                            {l.kind === "website" ? <Link href={`/leads/${l.leadId}`} className="hover:underline">{l.name}</Link> : l.name}
                          </td>
                          <td>{l.variant}</td>
                          <td className="text-muted">{CHANNEL_LABEL[l.channel] ?? l.channel}</td>
                          <td>
                            {[
                              l.purchase ? "Purchase request" : l.formAt ? "Landing-page form" : null,
                              l.repliedAt ? `Replied${l.replyCategory ? ` (${l.replyCategory.replace("_", " ")})` : ""}` : null,
                              l.won ? "Won" : null,
                            ]
                              .filter(Boolean)
                              .join(" · ")}
                          </td>
                          <td className="num text-right text-muted">{formatDateTime(respondedAt(l))}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </TableWrap>
              )}
            </Card>
          </div>
        </>
      )}

      {c.unmatched.length ? (
        <Card className="mt-6">
          <CardHeader
            title="Landing-page forms not tied to a lead"
            description="Came in since the first pitch without a pitch link, email domain, phone or business name we could match. Check admin.kyne.dev and mark the lead replied by hand if it's one of ours."
            icon={<Inbox />}
          />
          <TableWrap>
            <table className="table-base">
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Business</th>
                  <th>Contact</th>
                  <th className="text-right">When (UTC)</th>
                </tr>
              </thead>
              <tbody>
                {c.unmatched.map((u) => (
                  <tr key={`${u.contact}-${u.at.toISOString()}`}>
                    <td>{u.name ?? "—"}</td>
                    <td>{u.business ?? "—"}{u.purchase ? " · purchase" : ""}</td>
                    <td className="text-muted">{u.contact}</td>
                    <td className="num text-right text-muted">{formatDateTime(u.at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        </Card>
      ) : null}
    </>
  );
}
