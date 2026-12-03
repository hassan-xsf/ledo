"use client";

import { useState, type ReactNode } from "react";
import { Play, Save, Trash } from "lucide-react";
import { ActionForm, SubmitButton } from "@/components/ui/action-form";
import { Checkbox, Field, Input, Select, Textarea } from "@/components/ui/input";
import { Switch } from "@/components/jobs/job-controls";
import {
  deleteSocialSource,
  runSocialSource,
  saveSocialSettings,
  saveSocialSource,
  saveSocialTemplates,
  toggleSocialSource,
} from "@/app/actions/social-settings";
import type { SocialSource } from "@/db/schema";
import type { Settings } from "@/lib/settings";
import type { SocialSourceType } from "@/lib/types";

const TYPE_HELP: Record<SocialSourceType, { label: string; help: string; keywords: string; cost: string }> = {
  search: {
    label: "Search engine",
    help: 'Queries like site:instagram.com "DM to order" "Lahore". Cheapest seed.',
    keywords: "Phrases sellers put in bios, e.g. DM to order, order on WhatsApp, COD available",
    cost: "Free with DuckDuckGo/SearXNG; 1 Serper/Brave credit per page",
  },
  hashtag: {
    label: "Hashtags",
    help: "Owners of recent posts under these hashtags (Instagram).",
    keywords: "Hashtags without #, e.g. lawnsuits, homebakerylahore",
    cost: "Free (own scraper)",
  },
  ad_library: {
    label: "Ad Library",
    help: 'Pages running ads with a "Send message" / WhatsApp button: they pay to get buyers into DMs.',
    keywords: "Ad keywords, e.g. lawn suits, customised cakes",
    cost: "Free (own scraper)",
  },
  accounts: {
    label: "Supplier / big accounts",
    help: "Who wholesalers, fabric/packaging/print suppliers or big niche accounts tag in their posts. The densest list of real small sellers.",
    keywords: "",
    cost: "Free with the profile fetch",
  },
};

function Section({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <fieldset className="flex flex-col gap-3">
      <legend className="label mb-2">{title}</legend>
      {hint ? <p className="-mt-1 text-2xs text-subtle">{hint}</p> : null}
      {children}
    </fieldset>
  );
}

export function SourceForm({ source }: { source: SocialSource | null }) {
  const [type, setType] = useState<SocialSourceType>(source?.type ?? "search");
  const [platform, setPlatform] = useState(source?.platform ?? "instagram");
  const help = TYPE_HELP[type];
  const forcedPlatform = type === "hashtag" || type === "accounts" ? "instagram" : type === "ad_library" ? "facebook" : null;
  return (
    <ActionForm action={saveSocialSource} resetOnSuccess={!source} className="flex flex-col gap-3">
      {source ? <input type="hidden" name="id" value={source.id} /> : null}
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Name" htmlFor="src-name">
          <Input id="src-name" name="name" required defaultValue={source?.name} placeholder="Lahore clothing sellers" />
        </Field>
        <Field label="Type" htmlFor="src-type">
          <Select id="src-type" name="type" value={type} onChange={(e) => setType(e.target.value as SocialSourceType)}>
            {Object.entries(TYPE_HELP).map(([value, t]) => (
              <option key={value} value={value}>
                {t.label}
              </option>
            ))}
          </Select>
        </Field>
      </div>
      <p className="text-2xs text-subtle">
        {help.help} <span className="text-muted">Cost: {help.cost}.</span>
      </p>
      <div className="grid gap-3 sm:grid-cols-4">
        <Field label="Platform" htmlFor="src-platform">
          <Select
            id="src-platform"
            name="platform"
            value={forcedPlatform ?? platform}
            disabled={!!forcedPlatform}
            onChange={(e) => setPlatform(e.target.value as "instagram" | "facebook")}
          >
            <option value="instagram">Instagram</option>
            <option value="facebook">Facebook</option>
          </Select>
          {forcedPlatform ? <input type="hidden" name="platform" value={forcedPlatform} /> : null}
        </Field>
        <Field label="Country" htmlFor="src-country" hint="2 letters, e.g. PK">
          <Input id="src-country" name="country" maxLength={2} defaultValue={source?.country ?? ""} placeholder="PK" className="uppercase" />
        </Field>
        <Field label="City" htmlFor="src-city" hint="Optional">
          <Input id="src-city" name="city" defaultValue={source?.city ?? ""} placeholder="Lahore" />
        </Field>
        <Field label="Max new per run" htmlFor="src-max">
          <Input id="src-max" name="maxPerRun" type="number" min={1} max={200} defaultValue={source?.maxPerRun ?? 25} className="num" />
        </Field>
      </div>
      <Field label="Niche" htmlFor="src-niche" hint="The AI rejects accounts outside it. Leave empty for any niche.">
        <Input id="src-niche" name="niche" defaultValue={source?.niche ?? ""} placeholder="women's clothing" />
      </Field>
      {type === "accounts" ? (
        <Field label="Accounts" htmlFor="src-accounts" hint="Instagram handles of suppliers or big niche accounts, one per line. One is read per run.">
          <Textarea id="src-accounts" name="accounts" required defaultValue={source?.accounts.join("\n")} className="min-h-20 font-mono text-xs" placeholder={"fabrics.wholesale.pk\nlahore.packaging"} />
        </Field>
      ) : (
        <Field label="Keywords" htmlFor="src-keywords" hint={`${help.keywords}. One per line; one is used per run, in rotation.`}>
          <Textarea id="src-keywords" name="keywords" required defaultValue={source?.keywords.join("\n")} className="min-h-20 font-mono text-xs" />
        </Field>
      )}
      <label className="flex items-center gap-2 text-[13px]">
        <Checkbox name="active" defaultChecked={source?.active ?? true} />
        Active (the social-discover job runs it)
      </label>
      <div>
        <SubmitButton pendingLabel="Saving…">
          <Save />
          {source ? "Save source" : "Add source"}
        </SubmitButton>
      </div>
    </ActionForm>
  );
}

export function SourceRowActions({ source }: { source: SocialSource }) {
  return (
    <div className="flex items-center justify-end gap-1.5">
      <ActionForm action={toggleSocialSource} showMessage={false}>
        <input type="hidden" name="id" value={source.id} />
        <input type="hidden" name="active" value={String(!source.active)} />
        <Switch checked={source.active} label={source.active ? "Active: click to pause" : "Paused: click to activate"} />
      </ActionForm>
      <ActionForm action={runSocialSource} messageClassName="max-w-60">
        <input type="hidden" name="id" value={source.id} />
        <SubmitButton variant="secondary" size="xs" pendingLabel="Running…" title="Run this source once now">
          <Play />
          Run
        </SubmitButton>
      </ActionForm>
      <ActionForm action={deleteSocialSource} showMessage={false} confirm={`Delete source "${source.name}"? Its leads are kept.`}>
        <input type="hidden" name="id" value={source.id} />
        <SubmitButton variant="ghost" size="xs" title="Delete">
          <Trash />
        </SubmitButton>
      </ActionForm>
    </div>
  );
}

export function SocialRulesForm({ social, products = false }: { social: Settings["social"]; products?: boolean }) {
  const num = (name: keyof Settings["social"], label: string, hint?: string, step = 1, max?: number) => (
    <Field label={label} htmlFor={`s-${name}`} hint={hint}>
      <Input id={`s-${name}`} name={name} type="number" min={0} max={max} step={step} required defaultValue={Number(social[name])} className="num" />
    </Field>
  );
  const check = (name: keyof Settings["social"], label: string, hint: string) => (
    <label className="flex items-start gap-2 text-[13px]">
      <Checkbox name={name} defaultChecked={Boolean(social[name])} className="mt-0.5" />
      <span>
        {label}
        <span className="block text-xs text-subtle">{hint}</span>
      </span>
    </label>
  );
  const phrases = (name: "pricePhrases" | "orderPhrases" | "availablePhrases", label: string) => (
    <Field label={label} htmlFor={`s-${name}`} hint="Comma or line separated. Whole words, any case.">
      <Textarea id={`s-${name}`} name={name} defaultValue={social[name].join(", ")} className="min-h-16 font-mono text-xs" />
    </Field>
  );
  return (
    <ActionForm action={saveSocialSettings} className="flex flex-col gap-6">
      <Section title="Who to keep" hint="Keep: sells products, no real website, posted recently, enough buyers asking.">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {num("minFollowers", "Min followers")}
          {num("maxFollowers", "Max followers")}
          {num("maxDaysSinceLastPost", "Posted within (days)")}
          {num("postsToCheck", "Posts checked", "For pain score and the AI", 1, 12)}
          {num("painThreshold", "Pain threshold", "Buying-question comments needed")}
          {num("minAiConfidence", "Min AI confidence", "0 to 1", 0.05, 1)}
          <Field label="Default dial code" htmlFor="s-dial" hint="For local numbers in bios">
            <Input id="s-dial" name="defaultDialCode" defaultValue={social.defaultDialCode} className="num" />
          </Field>
        </div>
        <div className="grid gap-2.5 sm:grid-cols-2">
          {check("rejectIfWebsite", "Reject accounts with a real website", "Link pages, forms, WhatsApp and marketplaces don't count as a website.")}
          {check("useAi", "AI pass on recent posts", "Real seller? Niche, market, language, products with prices.")}
          {check("requirePainData", "Require comment data", "Off: accounts with no readable comments still pass (free direct mode).")}
          {check("lookalikes", "Add lookalikes", "Accounts qualified leads tag, collab with or show as related become new leads.")}
        </div>
      </Section>

      <Section title="Pain phrases" hint='Comments that count toward the pain score ("price?", "how to order?", "available?").'>
        <div className="grid gap-3 lg:grid-cols-3">
          {phrases("pricePhrases", "Price questions")}
          {phrases("orderPhrases", "How to order")}
          {phrases("availablePhrases", "Availability")}
        </div>
      </Section>

      <Section title="Pace and team">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {num("dailySendTarget", "Daily cap per platform", "New contacts per day on Instagram and on Facebook each; the To send queue hides a platform once it hits this")}
          {num("followUpDays", "Follow up after (days)")}
          {num("maxFollowUps", "Max follow-ups")}
          {num("claimMinutes", "Claim expires (min)", "A row opened by an intern is hidden from others this long")}
          {num("enrichBatch", "Enrich batch", "Profiles per run")}
          {num("qualifyBatch", "Qualify batch")}
          {products ? <input type="hidden" name="buildBatch" value={social.buildBatch} /> : num("buildBatch", "Build batch", "Store demos per run")}
          {num("draftBatch", "Draft batch")}
        </div>
      </Section>

      <div>
        <SubmitButton pendingLabel="Saving…">
          <Save />
          Save social settings
        </SubmitButton>
      </div>
    </ActionForm>
  );
}

const TEMPLATE_FIELDS: [keyof Settings["socialTemplates"], string, string][] = [
  ["whatsapp", "WhatsApp", "Pre-filled in wa.me links."],
  ["instagram", "Instagram DM", "Lands in Requests; keep it short."],
  ["facebookComment", "Facebook comment", "Posted publicly on their latest post: short, no greeting or sign-off."],
  ["emailSubject", "Email subject", "Email fallback."],
  ["email", "Email body", "Only used when the intern picks Email instead."],
  ["followUp", "Follow-up", "Sent after the follow-up delay when there's no reply."],
];

export function SocialTemplatesForm({ templates }: { templates: Settings["socialTemplates"] }) {
  return (
    <ActionForm action={saveSocialTemplates} className="flex flex-col gap-4">
      <p className="text-2xs text-subtle">
        Placeholders: {"{{handle}} {{name}} {{demoUrl}} {{niche}} {{senderName}} {{senderCompany}} {{senderWhatsapp}} {{senderEmail}}"}. The AI
        (when on) rewrites each DM in this style; these are used as-is when it is off or its draft fails checks.
      </p>
      <div className="grid gap-3 lg:grid-cols-2">
        {TEMPLATE_FIELDS.map(([name, label, hint]) => (
          <Field key={name} label={label} htmlFor={`t-${name}`} hint={hint}>
            {name === "emailSubject" ? (
              <Input id={`t-${name}`} name={name} defaultValue={templates[name]} required />
            ) : (
              <Textarea id={`t-${name}`} name={name} defaultValue={templates[name]} required className="min-h-28" />
            )}
          </Field>
        ))}
      </div>
      <div>
        <SubmitButton pendingLabel="Saving…">
          <Save />
          Save templates
        </SubmitButton>
      </div>
    </ActionForm>
  );
}
