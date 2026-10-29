"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Plus, Save } from "lucide-react";
import { ActionForm, SubmitButton } from "@/components/ui/action-form";
import { Checkbox, Field, Input } from "@/components/ui/input";
import { saveCampaign } from "@/app/actions/campaigns";
import type { Campaign } from "@/db/schema";

export function CampaignForm({ campaign }: { campaign?: Campaign | null }) {
  const router = useRouter();
  const editing = !!campaign;
  const [niche, setNiche] = useState(campaign?.niche ?? "");
  const [location, setLocation] = useState(campaign?.location ?? "");
  const generated = niche && location ? `${niche} in ${location}` : "landscaping in Austin, TX";

  return (
    <ActionForm
      action={saveCampaign}
      resetOnSuccess={!editing}
      onResult={(r) => {
        if (r.ok && editing) router.replace("/campaigns");
        if (r.ok && !editing) {
          setNiche("");
          setLocation("");
        }
      }}
      className="flex flex-col gap-3"
    >
      {campaign ? <input type="hidden" name="id" value={campaign.id} /> : null}
      <Field label="Name" htmlFor="c-name">
        <Input id="c-name" name="name" required maxLength={120} defaultValue={campaign?.name} placeholder="Austin landscapers" />
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Niche" htmlFor="c-niche">
          <Input id="c-niche" name="niche" required maxLength={120} value={niche} onChange={(e) => setNiche(e.target.value)} placeholder="landscaping" />
        </Field>
        <Field label="Location" htmlFor="c-location">
          <Input id="c-location" name="location" required maxLength={160} value={location} onChange={(e) => setLocation(e.target.value)} placeholder="Austin, TX" />
        </Field>
      </div>
      <Field label="Search query override" htmlFor="c-query" hint={<>Leave empty to search for <span className="text-muted">“{generated}”</span>.</>}>
        <Input id="c-query" name="query" maxLength={300} defaultValue={campaign?.query ?? ""} placeholder={generated} />
      </Field>
      <Field label="Max new leads per run" htmlFor="c-max" hint="Discovery stops adding leads for this campaign after this many per run.">
        <Input id="c-max" name="maxLeadsPerRun" type="number" min={1} max={500} required defaultValue={campaign?.maxLeadsPerRun ?? 20} className="w-28" />
      </Field>
      <label className="flex items-center gap-2 text-[13px] text-fg">
        <Checkbox name="active" defaultChecked={campaign?.active ?? true} />
        Active
        <span className="text-xs text-subtle">(included in scheduled discovery runs)</span>
      </label>
      <div className="flex items-center gap-2 pt-1">
        <SubmitButton pendingLabel="Saving…">
          {editing ? <Save /> : <Plus />}
          {editing ? "Save changes" : "Create campaign"}
        </SubmitButton>
        {editing ? (
          <Link href="/campaigns" className="text-xs text-muted hover:text-fg">
            Cancel
          </Link>
        ) : null}
      </div>
    </ActionForm>
  );
}
