"use client";

import { useRef, useState, useTransition } from "react";
import { Check, Copy, ExternalLink, Mail, MessageSquareReply, SkipForward, ThumbsDown, Trophy } from "lucide-react";
import { cn } from "@/components/cn";
import { formatRelative } from "@/components/format";
import { ActionForm, FormMessage, SubmitButton } from "@/components/ui/action-form";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Field, Textarea } from "@/components/ui/input";
import {
  claimSocialLead,
  emailSocialLead,
  logSocialReply,
  markSocialSent,
  setSocialOutcome,
  skipSocialLead,
} from "@/app/actions/social";
import type { ActionResult } from "@/app/actions/result";
import { CHANNEL_LABEL, deepLink, type ChannelLead } from "@/lib/social/links";
import type { BioLinkType, PainSignals, SocialChannel } from "@/lib/types";

export type QueueMode = "send" | "followups" | "waiting" | "replied";

export interface QueueLead extends ChannelLead {
  id: number;
  displayName: string | null;
  bio: string | null;
  category: string | null;
  followers: number | null;
  lastPostAt: Date | null;
  linkType: BioLinkType | null;
  externalUrls: string[];
  painScore: number | null;
  pain: PainSignals | null;
  products: { name: string; price?: string }[];
  foundVia: string | null;
  channel: SocialChannel;
  demoUrl: string | null;
  demoVideoUrl: string | null;
  demoViewedAt: Date | null;
  contactedAt: Date | null;
  contactedBy: string | null;
  followUps: number;
  claimedBy: string | null;
  reply?: { body: string; category: string | null; actor: string | null } | null;
}

const CHANNEL_TONE: Record<SocialChannel, string> = {
  whatsapp: "border-tone-teal/40 text-tone-teal",
  instagram: "border-tone-violet/40 text-tone-violet",
  messenger: "border-tone-sky/40 text-tone-sky",
  email: "border-border-strong text-muted",
};

const LINK_TEXT: Record<BioLinkType, string> = {
  none: "No bio link",
  whatsapp: "Bio link: WhatsApp",
  link_in_bio: "Bio link: link page",
  form: "Bio link: order form",
  marketplace: "Bio link: marketplace shop",
  social: "Bio link: another social profile",
  website: "Bio link: website",
};

const SKIP_OPTIONS = [
  ["not_a_seller", "Not a seller"],
  ["has_website", "Already has a site"],
  ["private", "Account private"],
  ["wrong_niche", "Wrong niche"],
  ["cant_message", "Can't message them"],
  ["other", "Other"],
] as const;

const REPLY_OPTIONS = [
  ["interested", "Interested", "Pings Hassan right away"],
  ["question", "Question / pricing", "Keeps the lead open"],
  ["not_interested", "Not interested", "Marks the lead lost"],
  ["has_website", "Already has a site", "Marks the lead lost"],
  ["other", "Other", "Keeps the lead open"],
] as const;

function compact(n: number | null): string {
  return n == null ? "?" : new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 }).format(n).toLowerCase();
}

function profileHref(l: ChannelLead) {
  return l.platform === "instagram" ? `https://www.instagram.com/${l.handle}/` : `https://www.facebook.com/${l.handle}`;
}

function painLine(l: QueueLead): string | null {
  if (!l.pain?.checked) return null;
  const parts = [
    l.pain.price ? `${l.pain.price} "price?"` : "",
    l.pain.order ? `${l.pain.order} "how to order?"` : "",
    l.pain.available ? `${l.pain.available} "available?"` : "",
  ].filter(Boolean);
  return parts.length ? `${parts.join(", ")} comments on recent posts` : null;
}

export function QueueRow({ lead, mode, draft, subject, user }: { lead: QueueLead; mode: QueueMode; draft: string; subject: string; user: string }) {
  const [text, setText] = useState(draft);
  const [claim, setClaim] = useState<"none" | "mine">(lead.claimedBy === user ? "mine" : "none");
  const [msg, setMsg] = useState<ActionResult | null>(null);
  const [copied, setCopied] = useState(false);
  const [, startTransition] = useTransition();
  const skipRef = useRef<HTMLDialogElement>(null);
  const replyRef = useRef<HTMLDialogElement>(null);
  const label = CHANNEL_LABEL[lead.channel];
  const editable = mode === "send" || mode === "followups";
  const link = deepLink(lead.channel, lead, text, subject);

  async function ensureClaim(): Promise<boolean> {
    if (claim === "mine" || !editable) return true;
    const res = await claimSocialLead(lead.id);
    if (res.ok) setClaim("mine");
    else setMsg(res);
    return res.ok;
  }

  const pain = painLine(lead);
  const posted = lead.lastPostAt ? `posted ${formatRelative(lead.lastPostAt)}` : null;

  return (
    <article className="grid gap-4 border-b border-border px-4 py-5 last:border-b-0 md:grid-cols-[minmax(0,300px)_minmax(0,1fr)_200px] md:gap-6">
      {/* Who */}
      <div className="min-w-0 font-mono text-xs leading-relaxed text-muted">
        <span className={cn("inline-flex h-6 items-center rounded-full border px-2.5 text-xs", CHANNEL_TONE[lead.channel])}>{label.badge}</span>
        <a href={profileHref(lead)} target="_blank" rel="noreferrer" className="mt-2 block truncate font-sans text-[15px] font-semibold text-fg hover:underline">
          @{lead.handle}
        </a>
        {lead.displayName ? <p className="truncate text-subtle">{lead.displayName}</p> : null}
        <p>
          {lead.platform === "instagram" ? "Instagram" : "Facebook"} · {compact(lead.followers)} followers
        </p>
        {lead.category || posted ? <p>{[lead.category, posted].filter(Boolean).join(" · ")}</p> : null}
        {lead.linkType && lead.linkType !== "none" ? (
          <p className="truncate" title={lead.externalUrls.join("\n")}>
            {LINK_TEXT[lead.linkType]}
          </p>
        ) : lead.bio ? (
          <p className="line-clamp-2" title={lead.bio}>
            Bio: &ldquo;{lead.bio.replace(/\s+/g, " ").slice(0, 90)}&rdquo;
          </p>
        ) : null}
        {pain ? <p className="mt-1.5 text-tone-amber">{pain}</p> : <p className="mt-1.5 text-subtle">Pain unknown (no comments read)</p>}
        {lead.products.length ? (
          <p className="mt-1 line-clamp-2 text-subtle" title={lead.products.map((p) => `${p.name} ${p.price ?? ""}`).join("\n")}>
            Sells: {lead.products.slice(0, 3).map((p) => `${p.name}${p.price ? ` (${p.price})` : ""}`).join(", ")}
          </p>
        ) : null}
        {lead.foundVia ? <p className="mt-1 truncate text-2xs text-subtle">via {lead.foundVia}</p> : null}
      </div>

      {/* Message */}
      <div className="min-w-0">
        {mode === "replied" && lead.reply ? (
          <>
            <p className="label">Their reply · {lead.reply.category?.replace(/_/g, " ")}</p>
            <p className="mt-2 whitespace-pre-wrap rounded-lg border border-border bg-bg/70 p-4 text-[14px] leading-relaxed">{lead.reply.body}</p>
          </>
        ) : (
          <>
            <label htmlFor={`msg-${lead.id}`} className="label block">
              {mode === "followups" ? `Follow-up ${lead.followUps + 1}` : mode === "waiting" ? "Sent" : "Message"}
              {editable ? " · edit before sending if needed" : ""}
            </label>
            <Textarea
              id={`msg-${lead.id}`}
              value={text}
              readOnly={!editable}
              onChange={(e) => setText(e.target.value)}
              onFocus={() => void ensureClaim()}
              rows={7}
              className="mt-2 rounded-lg bg-bg/70 p-4 font-sans text-[14px] leading-relaxed"
            />
          </>
        )}
        <div className="mt-2 font-mono text-2xs uppercase tracking-wider text-subtle">
          {lead.demoUrl ? (
            <p>
              Demo ·{" "}
              <a href={lead.demoUrl} target="_blank" rel="noreferrer" className="hover:text-fg hover:underline">
                {lead.demoUrl.replace(/^https?:\/\//, "")}
              </a>{" "}
              · {lead.demoViewedAt ? <span className="text-tone-green">viewed {formatRelative(lead.demoViewedAt)}</span> : "not viewed yet"}
            </p>
          ) : null}
          {lead.demoVideoUrl ? (
            <p className="mt-1">
              Attach · screen recording ·{" "}
              <a href={lead.demoVideoUrl} target="_blank" rel="noreferrer" download className="text-fg hover:underline">
                download
              </a>
            </p>
          ) : null}
          {lead.contactedAt && mode !== "send" ? (
            <p className="mt-1">
              First sent {formatRelative(lead.contactedAt)} by {lead.contactedBy}
            </p>
          ) : null}
        </div>
      </div>

      {/* Actions */}
      <div className="flex flex-col gap-2">
        {mode !== "replied" && link ? (
          <Button
            variant="primary"
            size="md"
            className="h-10 bg-tone-amber text-[14px] text-bg hover:bg-tone-amber/85"
            onClick={() =>
              startTransition(async () => {
                if (await ensureClaim()) window.open(link, "_blank", "noopener");
              })
            }
          >
            <ExternalLink />
            {mode === "waiting" ? "Open chat" : label.open}
          </Button>
        ) : null}
        {editable ? (
          <>
            <Button
              size="md"
              className="h-10 text-[14px]"
              onClick={() =>
                startTransition(async () => {
                  if (!(await ensureClaim())) return;
                  try {
                    await navigator.clipboard.writeText(text);
                    setCopied(true);
                    setTimeout(() => setCopied(false), 1500);
                  } catch {
                    setMsg({ ok: false, error: "Clipboard blocked; select the text and copy it" });
                  }
                })
              }
            >
              {copied ? <Check className="text-tone-green" /> : <Copy />}
              {copied ? "Copied" : "Copy message"}
            </Button>
            <ActionForm action={markSocialSent} onResult={setMsg} showMessage={false}>
              <input type="hidden" name="id" value={lead.id} />
              <input type="hidden" name="body" value={text} />
              <SubmitButton variant="secondary" size="md" className="h-10 w-full text-[14px]" pendingLabel="Saving…">
                Mark sent
              </SubmitButton>
            </ActionForm>
          </>
        ) : null}
        {mode === "followups" || mode === "waiting" ? (
          <Button size="md" className="h-10 text-[14px]" onClick={() => replyRef.current?.showModal()}>
            <MessageSquareReply />
            Got reply
          </Button>
        ) : null}
        {mode === "replied" ? (
          <>
            <Button size="md" className="h-10 text-[14px]" onClick={() => replyRef.current?.showModal()}>
              <MessageSquareReply />
              Log another reply
            </Button>
            <div className="grid grid-cols-2 gap-2">
              {(["won", "lost"] as const).map((o) => (
                <ActionForm key={o} action={setSocialOutcome} onResult={setMsg} showMessage={false}>
                  <input type="hidden" name="id" value={lead.id} />
                  <input type="hidden" name="outcome" value={o} />
                  <SubmitButton variant={o === "won" ? "primary" : "secondary"} size="md" className="h-10 w-full">
                    {o === "won" ? <Trophy /> : <ThumbsDown />}
                    {o === "won" ? "Won" : "Lost"}
                  </SubmitButton>
                </ActionForm>
              ))}
            </div>
          </>
        ) : null}
        {editable && lead.businessEmail && lead.channel !== "email" ? (
          <ActionForm action={emailSocialLead} onResult={setMsg} showMessage={false} confirm={`Email ${lead.businessEmail} the store link instead of messaging?`}>
            <input type="hidden" name="id" value={lead.id} />
            <SubmitButton variant="ghost" size="sm" className="w-full" pendingLabel="Sending…">
              <Mail />
              Email instead
            </SubmitButton>
          </ActionForm>
        ) : null}
        {mode !== "replied" ? (
          <Button size="md" className="h-10 text-[14px]" onClick={() => skipRef.current?.showModal()}>
            <SkipForward />
            Skip
          </Button>
        ) : null}
        {msg ? <FormMessage result={msg} /> : null}
      </div>

      <Dialog ref={skipRef} title={`Skip @${lead.handle}?`} description="The reason trains the AI filter, so pick the closest one.">
        <ActionForm
          action={skipSocialLead}
          className="flex flex-col gap-3"
          onResult={(r) => {
            setMsg(r);
            if (r.ok) skipRef.current?.close();
          }}
        >
          <input type="hidden" name="id" value={lead.id} />
          <div className="grid grid-cols-2 gap-1.5">
            {SKIP_OPTIONS.map(([value, text], i) => (
              <label key={value} className="flex cursor-pointer items-center gap-2 rounded-md border border-border px-2.5 py-2 text-[13px] has-[:checked]:border-accent has-[:checked]:bg-accent/10">
                <input type="radio" name="reason" value={value} required defaultChecked={i === 0} className="accent-[rgb(var(--accent-strong))]" />
                {text}
              </label>
            ))}
          </div>
          <Field label="Note (optional)" htmlFor={`skip-note-${lead.id}`}>
            <Textarea id={`skip-note-${lead.id}`} name="note" maxLength={300} className="min-h-16" />
          </Field>
          <div className="flex justify-end">
            <SubmitButton size="md" pendingLabel="Skipping…">
              Skip lead
            </SubmitButton>
          </div>
        </ActionForm>
      </Dialog>

      <Dialog ref={replyRef} title={`Reply from @${lead.handle}`} description="Paste what they said so the team can see it.">
        <ActionForm
          action={logSocialReply}
          className="flex flex-col gap-3"
          resetOnSuccess
          onResult={(r) => {
            setMsg(r);
            if (r.ok) replyRef.current?.close();
          }}
        >
          <input type="hidden" name="id" value={lead.id} />
          <div className="flex flex-col gap-1.5">
            {REPLY_OPTIONS.map(([value, text, hint], i) => (
              <label key={value} className="flex cursor-pointer items-center gap-2 rounded-md border border-border px-2.5 py-2 text-[13px] has-[:checked]:border-accent has-[:checked]:bg-accent/10">
                <input type="radio" name="category" value={value} required defaultChecked={i === 0} className="accent-[rgb(var(--accent-strong))]" />
                <span>{text}</span>
                <span className="ml-auto text-2xs text-subtle">{hint}</span>
              </label>
            ))}
          </div>
          <Field label="Their message" htmlFor={`reply-${lead.id}`}>
            <Textarea id={`reply-${lead.id}`} name="text" maxLength={4000} className="min-h-20" />
          </Field>
          <div className="flex justify-end">
            <SubmitButton size="md" pendingLabel="Saving…">
              Log reply
            </SubmitButton>
          </div>
        </ActionForm>
      </Dialog>
    </article>
  );
}
