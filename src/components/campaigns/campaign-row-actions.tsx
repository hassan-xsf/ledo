"use client";

import { Radar, Sparkles, Trash } from "lucide-react";
import { ActionForm, SubmitButton } from "@/components/ui/action-form";
import { Switch } from "@/components/jobs/job-controls";
import { deleteCampaign, generateCampaigns, runCampaignDiscovery, toggleCampaign } from "@/app/actions/campaigns";

export function CampaignActiveToggle({ id, active }: { id: number; active: boolean }) {
  return (
    <ActionForm action={toggleCampaign} showMessage={false}>
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="active" value={String(!active)} />
      <Switch checked={active} label={active ? "Active: click to pause" : "Paused: click to activate"} />
    </ActionForm>
  );
}

export function RunDiscoveryButton({ id }: { id: number }) {
  return (
    <ActionForm action={runCampaignDiscovery} className="flex flex-col items-end gap-1" messageClassName="max-w-64 text-right">
      <input type="hidden" name="id" value={id} />
      <SubmitButton variant="secondary" size="xs" pendingLabel="Discovering…">
        <Radar />
        Run discovery
      </SubmitButton>
    </ActionForm>
  );
}

export function DeleteCampaignButton({ id, name }: { id: number; name: string }) {
  return (
    <ActionForm action={deleteCampaign} confirm={`Delete campaign "${name}"? Its leads are kept but unassigned.`} showMessage={false}>
      <input type="hidden" name="id" value={id} />
      <SubmitButton variant="ghost" size="xs" title="Delete campaign" className="hover:text-tone-red">
        <Trash />
        <span className="sr-only">Delete</span>
      </SubmitButton>
    </ActionForm>
  );
}

export function GenerateCampaignsButton() {
  return (
    <ActionForm action={generateCampaigns} className="flex flex-col items-end gap-1" messageClassName="max-w-96 text-right">
      <SubmitButton variant="primary" size="sm" pendingLabel="Thinking…">
        <Sparkles />
        Generate with AI
      </SubmitButton>
    </ActionForm>
  );
}
