"use client";

import { useState } from "react";
import { Plus, Save, Send, X } from "lucide-react";
import { ActionForm, SubmitButton } from "@/components/ui/action-form";
import { Checkbox, Field, Input, Select, Textarea } from "@/components/ui/input";
import { RelativeTime } from "@/components/ui/relative-time";
import {
  addSuppressions,
  removeSuppression,
  saveAiSettings,
  saveExtension,
  saveLimits,
  saveNiches,
  saveSenderSettings,
  sendTestEmailAction,
} from "@/app/actions/settings";
import type { Settings } from "@/lib/settings";
import { BUILDER_THEMES, type BuilderTheme, type Niche } from "@/lib/types";

export function SenderForm({ sender }: { sender: Settings["sender"] }) {
  const fields: { name: keyof Settings["sender"]; label: string; type?: string; hint?: string }[] = [
    { name: "name", label: "Name" },
    { name: "company", label: "Company" },
    { name: "email", label: "Email", type: "email", hint: "Shown in templates; replies go here." },
    { name: "whatsapp", label: "WhatsApp", hint: "Used by {{senderWhatsapp}}." },
    { name: "website", label: "Website", type: "url" },
    { name: "phone", label: "Phone", hint: "Filled into phone fields on contact forms." },
  ];
  return (
    <ActionForm action={saveSenderSettings} className="flex flex-col gap-4">
      <div className="grid gap-3 sm:grid-cols-2">
        {fields.map((f) => (
          <Field key={f.name} label={f.label} htmlFor={`sender-${f.name}`} hint={f.hint}>
            <Input id={`sender-${f.name}`} name={f.name} type={f.type ?? "text"} defaultValue={sender[f.name]} required={f.name === "name" || f.name === "email"} />
          </Field>
        ))}
      </div>
      <div>
        <SubmitButton pendingLabel="Saving…">
          <Save />
          Save sender
        </SubmitButton>
      </div>
    </ActionForm>
  );
}

export function LimitsForm({ limits }: { limits: Settings["limits"] }) {
  const num = (name: keyof Settings["limits"], label: string, hint: string, max = 500) => (
    <Field label={label} htmlFor={`limits-${name}`} hint={hint}>
      <Input id={`limits-${name}`} name={name} type="number" min={0} max={max} required defaultValue={Number(limits[name])} className="num" />
    </Field>
  );
  return (
    <ActionForm action={saveLimits} className="flex flex-col gap-4">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {num("dailyOutreachCap", "Daily outreach cap", "Businesses contacted per UTC day (forms + emails). Set high for no limit.", 10_000)}
        {num("dailyEmailCap", "Daily email cap", "Scheduled emails per UTC day; forms are not limited by this.", 10_000)}
        {num("scrapeBatch", "Scrape batch", "Leads per scrape run.")}
        {num("buildBatch", "Build batch", "Demo builds requested per run.")}
        {num("outreachBatch", "Outreach batch", "Leads contacted per run.")}
        {num("sendWindowStartHour", "Send window start", "Hour 0-23, in the lead's local time (from its address; worker time if unknown).", 24)}
        {num("sendWindowEndHour", "Send window end", "Outreach stops at this hour.", 24)}
        {num("minSiteScore", "Min site score", "Skip building demos for sites whose audit scored below this (0-100, higher = weaker site). 0 = off.", 100)}
      </div>
      <label className="flex items-center gap-2 text-[13px]">
        <Checkbox name="preferForm" defaultChecked={limits.preferForm} />
        Send the contact form before the email (both are always sent when both exist)
      </label>
      <label className="flex items-center gap-2 text-[13px]">
        <Checkbox name="autoForm" defaultChecked={limits.autoForm} />
        Auto-submit contact forms (the worker sends on its own; off = only a person's Send does)
      </label>
      <label className="flex items-center gap-2 text-[13px]">
        <Checkbox name="useEmail" defaultChecked={limits.useEmail} />
        Use email at all (off = forms only: email-only leads are skipped before a demo is built, and nothing is emailed)
      </label>
      <label className="flex items-center gap-2 text-[13px]">
        <Checkbox name="autoEmail" defaultChecked={limits.autoEmail} />
        Auto-send emails (the worker sends on its own; off = only a person's Send does)
      </label>
      <div>
        <SubmitButton pendingLabel="Saving…">
          <Save />
          Save limits
        </SubmitButton>
      </div>
    </ActionForm>
  );
}

export function NichesForm({ niches }: { niches: Settings["niches"] }) {
  const [rows, setRows] = useState<Niche[]>(niches.list);
  const patch = (i: number, p: Partial<Niche>) => setRows((r) => r.map((row, j) => (j === i ? { ...row, ...p } : row)));
  return (
    <ActionForm action={saveNiches} className="flex flex-col gap-3">
      <input type="hidden" name="list" value={JSON.stringify(rows)} />
      <table className="table-base">
        <thead>
          <tr>
            <th>Niche</th>
            <th>Builder theme</th>
            <th className="text-center">Website leads</th>
            <th className="text-center">Social leads</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr key={i}>
              <td>
                <Input aria-label="Niche" value={row.name} onChange={(e) => patch(i, { name: e.target.value })} placeholder="e.g. clothing" required />
              </td>
              <td>
                <Select aria-label="Builder theme" value={row.theme} onChange={(e) => patch(i, { theme: e.target.value as BuilderTheme })}>
                  {BUILDER_THEMES.map((t) => (
                    <option key={t} value={t}>
                      {t}
                    </option>
                  ))}
                </Select>
              </td>
              <td className="text-center">
                <Checkbox aria-label="Website leads" checked={row.website} onChange={(e) => patch(i, { website: e.target.checked })} />
              </td>
              <td className="text-center">
                <Checkbox aria-label="Social leads" checked={row.social} onChange={(e) => patch(i, { social: e.target.checked })} />
              </td>
              <td className="text-right">
                <button type="button" onClick={() => setRows((r) => r.filter((_, j) => j !== i))} className="text-subtle hover:text-tone-red" title="Remove">
                  <X className="size-4" />
                  <span className="sr-only">Remove</span>
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={() => setRows((r) => [...r, { name: "", theme: "landscaping", website: true, social: true }])}
          className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs text-muted hover:bg-surface-2 hover:text-fg"
        >
          <Plus className="size-3.5" />
          Add niche
        </button>
        <SubmitButton pendingLabel="Saving…">
          <Save />
          Save niches
        </SubmitButton>
      </div>
    </ActionForm>
  );
}

export function ExtensionForm({ extension }: { extension: Settings["extension"] }) {
  return (
    <ActionForm action={saveExtension} className="flex flex-col gap-3">
      <label className="flex items-start gap-2 text-[13px]">
        <Checkbox name="enabled" defaultChecked={extension.enabled} className="mt-0.5" />
        <span>
          Extension enabled
          <span className="block text-xs text-subtle">Off: every extension call is refused, for everyone, until you turn it back on.</span>
        </span>
      </label>
      <div>
        <SubmitButton pendingLabel="Saving…">
          <Save />
          Save
        </SubmitButton>
      </div>
    </ActionForm>
  );
}

export function AiSettingsForm({ ai }: { ai: Settings["ai"] }) {
  return (
    <ActionForm action={saveAiSettings} className="flex flex-col gap-4">
      <div className="flex flex-col gap-2.5">
        <label className="flex items-start gap-2 text-[13px]">
          <Checkbox name="personalizeMessages" defaultChecked={ai.personalizeMessages} className="mt-0.5" />
          <span>
            Write personalised messages with AI
            <span className="block text-xs text-subtle">The email and form templates below are used as the fallback.</span>
          </span>
        </label>
        <label className="flex items-start gap-2 text-[13px]">
          <Checkbox name="assistForms" defaultChecked={ai.assistForms} className="mt-0.5" />
          <span>
            Use AI to find and label contact forms
            <span className="block text-xs text-subtle">Labels unclear fields, picks between forms and finds contact pages.</span>
          </span>
        </label>
      </div>
      <Field label="Tone" htmlFor="ai-tone" hint="How the messages should sound.">
        <Input id="ai-tone" name="tone" maxLength={300} defaultValue={ai.tone} placeholder="friendly, confident and brief" />
      </Field>
      <Field label="Extra instructions" htmlFor="ai-extra" hint="Anything else the AI should always or never do.">
        <Textarea
          id="ai-extra"
          name="extraInstructions"
          maxLength={4000}
          defaultValue={ai.extraInstructions}
          placeholder="e.g. Mention that the demo is free and takes no commitment. Never promise pricing."
        />
      </Field>
      <div>
        <SubmitButton pendingLabel="Saving…">
          <Save />
          Save AI settings
        </SubmitButton>
      </div>
    </ActionForm>
  );
}

export function SuppressionManager({
  items,
}: {
  items: { id: number; value: string; reason: string | null; createdAt: Date }[];
}) {
  return (
    <div className="grid gap-4 lg:grid-cols-[340px_1fr]">
      <ActionForm action={addSuppressions} resetOnSuccess className="flex flex-col gap-3">
        <Field label="Emails or domains" htmlFor="supp-values" hint="One per line, or comma separated. A domain blocks every address at it.">
          <Textarea id="supp-values" name="values" placeholder={"owner@example.com\nexample.org"} className="min-h-24 font-mono text-xs" required />
        </Field>
        <Field label="Reason" htmlFor="supp-reason">
          <Input id="supp-reason" name="reason" placeholder="Asked not to be contacted" />
        </Field>
        <div>
          <SubmitButton pendingLabel="Adding…">
            <Plus />
            Add to list
          </SubmitButton>
        </div>
      </ActionForm>

      <div className="min-w-0 overflow-hidden rounded-md border border-border">
        {items.length === 0 ? (
          <p className="px-4 py-8 text-center text-xs text-subtle">
            Nobody is suppressed yet. Unsubscribes and manual blocks show up here.
          </p>
        ) : (
          <div className="max-h-80 overflow-auto">
            <table className="table-base">
              <thead>
                <tr>
                  <th>Value</th>
                  <th>Reason</th>
                  <th>Added</th>
                  <th className="w-10">
                    <span className="sr-only">Remove</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {items.map((s) => (
                  <tr key={s.id}>
                    <td className="font-mono text-xs">{s.value}</td>
                    <td className="max-w-[240px] truncate text-xs text-muted">{s.reason ?? "—"}</td>
                    <td className="text-xs text-muted">
                      <RelativeTime value={s.createdAt} />
                    </td>
                    <td>
                      <ActionForm action={removeSuppression} showMessage={false} confirm={`Allow contacting ${s.value} again?`}>
                        <input type="hidden" name="id" value={s.id} />
                        <SubmitButton variant="ghost" size="xs" title={`Remove ${s.value}`}>
                          <X />
                          <span className="sr-only">Remove</span>
                        </SubmitButton>
                      </ActionForm>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

export function TestEmailForm({ defaultTo }: { defaultTo: string }) {
  return (
    <ActionForm action={sendTestEmailAction} className="flex flex-col gap-2">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
        <Field label="Send to" htmlFor="test-to" className="sm:w-80">
          <Input id="test-to" name="to" type="email" required defaultValue={defaultTo} />
        </Field>
        <SubmitButton variant="secondary" size="md" pendingLabel="Sending…">
          <Send />
          Send test email
        </SubmitButton>
      </div>
    </ActionForm>
  );
}
