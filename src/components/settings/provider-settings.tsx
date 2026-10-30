"use client";

import { Save } from "lucide-react";
import { ActionForm, SubmitButton } from "@/components/ui/action-form";
import { Checkbox, Field, Input, Select } from "@/components/ui/input";
import { saveProviderKeys, saveProviderSettings, saveSchedules } from "@/app/actions/social-settings";
import type { Settings } from "@/lib/settings";
import type { JobName } from "@/lib/types";
import type { ProviderStatus } from "@/providers";

export function ProviderChoicesForm({ providers }: { providers: Settings["providers"] }) {
  const text = (name: keyof Settings["providers"], label: string, hint?: string) => (
    <Field label={label} htmlFor={`p-${name}`} hint={hint}>
      <Input id={`p-${name}`} name={name} defaultValue={String(providers[name])} className="font-mono text-xs" />
    </Field>
  );
  const num = (name: keyof Settings["providers"], label: string, hint?: string, step = 1) => (
    <Field label={label} htmlFor={`p-${name}`} hint={hint}>
      <Input id={`p-${name}`} name={name} type="number" min={0} step={step} defaultValue={Number(providers[name])} className="num" />
    </Field>
  );
  return (
    <ActionForm action={saveProviderSettings} className="flex flex-col gap-4">
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="Search engine" htmlFor="p-search" hint="Tried first; other configured engines are the fallback">
          <Select id="p-search" name="search" defaultValue={providers.search}>
            <option value="duckduckgo">DuckDuckGo (free, no key)</option>
            <option value="searxng">SearXNG (free, self-hosted)</option>
            <option value="serper">Serper (2,500 free once)</option>
            <option value="serpapi">SerpAPI (250 free / month)</option>
            <option value="brave">Brave ($5/month credit)</option>
          </Select>
        </Field>
        <Field label="Instagram profiles" htmlFor="p-ig" hint="Graph API is free (business/creator accounts only); Apify costs credits; direct is free but counts-only when rate limited">
          <Select id="p-ig" name="instagramProfiles" defaultValue={providers.instagramProfiles}>
            <option value="graph">Instagram Graph API (free)</option>
            <option value="direct">Direct (free)</option>
            <option value="apify">Apify</option>
          </Select>
        </Field>
        <Field label="Facebook Pages" htmlFor="p-fb">
          <Select id="p-fb" name="facebookPages" defaultValue={providers.facebookPages}>
            <option value="direct">Direct (free)</option>
            <option value="apify">Apify</option>
          </Select>
        </Field>
      </div>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        {num("apifyMonthlyBudgetUsd", "Apify budget ($/month)", "Jobs stop calling Apify at this spend", 0.5)}
        {num("searchMonthlyLimit", "Serper / Brave calls / month", "Search and Maps calls")}
        {num("serpapiMonthlyLimit", "SerpAPI calls / month", "Free plan is 250")}
        {num("directDelaySeconds", "Direct fetch delay (s)", "Between logged-out profile fetches")}
        {num("directDailyLimit", "Direct fetches / day", "Per platform")}
        {num("graphHourlyLimit", "Graph API lookups / hour", "Meta allows about 200")}
      </div>
      <details>
        <summary className="text-xs text-muted hover:text-fg">Apify actors (swap for cheaper community actors)</summary>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          {text("apifyInstagramProfileActor", "Instagram profiles", "apify/instagram-profile-scraper ≈ $2.30 / 1k")}
          {text("apifyInstagramCommentsActor", "Instagram comments")}
          {text("apifyInstagramHashtagActor", "Instagram hashtags")}
          {text("apifyFacebookPagesActor", "Facebook Pages")}
          {text("apifyAdLibraryActor", "Ad Library")}
        </div>
      </details>
      <div>
        <SubmitButton pendingLabel="Saving…">
          <Save />
          Save provider settings
        </SubmitButton>
      </div>
    </ActionForm>
  );
}

export function ProviderKeysForm({ providers }: { providers: ProviderStatus[] }) {
  const withKeys = providers.filter((p) => p.keys.length);
  return (
    <ActionForm action={saveProviderKeys} resetOnSuccess className="flex flex-col gap-3">
      <p className="text-2xs text-subtle">Stored in the database. Leave blank to keep the current value. Env variables of the same name are the fallback.</p>
      <div className="grid gap-3 sm:grid-cols-2">
        {withKeys.flatMap((p) =>
          p.keys.map((k) => (
            <Field
              key={k.name}
              label={`${p.name} · ${k.label}`}
              htmlFor={`k-${k.name}`}
              hint={
                <span className="flex items-center justify-between gap-2">
                  <span className="font-mono">{p.masked[k.name] ? `${k.name} = ${p.masked[k.name]}` : `${k.name} not set`}</span>
                  {p.masked[k.name] ? (
                    <label className="flex items-center gap-1">
                      <Checkbox name={`clear_${k.name}`} /> clear
                    </label>
                  ) : null}
                </span>
              }
            >
              <Input id={`k-${k.name}`} name={k.name} type={k.secret ? "password" : "text"} autoComplete="off" placeholder={p.masked[k.name] || "not set"} />
            </Field>
          )),
        )}
      </div>
      <div>
        <SubmitButton pendingLabel="Saving…">
          <Save />
          Save keys
        </SubmitButton>
      </div>
    </ActionForm>
  );
}

export interface ScheduleRow {
  name: JobName;
  label: string;
  description: string;
  defaultSchedule: string;
  schedule: string;
  scheduleText: string;
  enabled: boolean;
}

export function SchedulesForm({ rows }: { rows: ScheduleRow[] }) {
  return (
    <ActionForm action={saveSchedules} className="flex flex-col gap-3">
      <div className="overflow-x-auto rounded-md border border-border">
        <table className="table-base min-w-[760px]">
          <thead>
            <tr>
              <th className="w-10">On</th>
              <th>Job</th>
              <th className="w-56">Cron (min hour day month weekday)</th>
              <th>Now</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.name}>
                <td>
                  <Checkbox name={`enabled_${r.name}`} defaultChecked={r.enabled} aria-label={`Enable ${r.label}`} />
                </td>
                <td>
                  <span className="text-[13px] font-medium">{r.label}</span>
                  <span className="block text-2xs text-subtle">{r.description}</span>
                </td>
                <td>
                  <Input name={`schedule_${r.name}`} defaultValue={r.schedule} placeholder={r.defaultSchedule} className="font-mono text-xs" aria-label={`${r.label} schedule`} />
                </td>
                <td className="text-xs text-muted">
                  {r.scheduleText}
                  {r.schedule !== r.defaultSchedule ? <span className="block font-mono text-2xs text-subtle">default {r.defaultSchedule}</span> : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-2xs text-subtle">
        Times are the worker&apos;s timezone (TZ). Examples: <code>*/15 * * * *</code> every 15 min · <code>0 9-17 * * *</code> hourly 9:00-17:00 ·{" "}
        <code>30 10 * * 1-5</code> weekdays 10:30. Clear a field to go back to the default.
      </p>
      <div>
        <SubmitButton pendingLabel="Saving…">
          <Save />
          Save schedules
        </SubmitButton>
      </div>
    </ActionForm>
  );
}
