"use client";

import { Ban, Hammer, MessageSquare, Pause, Play, RefreshCw, RotateCcw, ScanSearch, Send, Trash, Trophy, X } from "lucide-react";
import { ActionForm, SubmitButton } from "@/components/ui/action-form";
import { Textarea } from "@/components/ui/input";
import { leadStatusAction, runLeadJob, saveLeadNotes, suppressLead } from "@/app/actions/leads";
import type { JobName, LeadStatus } from "@/lib/types";

const STAGES: { job: JobName; label: string; input: LeadStatus; icon: typeof Send }[] = [
  { job: "scrape", label: "Run scrape", input: "discovered", icon: ScanSearch },
  { job: "build", label: "Run build", input: "qualified", icon: Hammer },
  { job: "build-poll", label: "Check build", input: "building", icon: RefreshCw },
  { job: "outreach", label: "Run outreach", input: "demo_ready", icon: Send },
];

/** "Run <stage> now" buttons; the one matching the lead's status is primary. */
export function LeadRunButtons({ leadId, status, products = false }: { leadId: number; status: LeadStatus; products?: boolean }) {
  return (
    <ActionForm action={runLeadJob} className="flex flex-col gap-2" messageClassName="max-w-xl">
      <input type="hidden" name="leadId" value={leadId} />
      <div className="flex flex-wrap gap-2">
        {STAGES.filter((s) => !products || (s.job !== "build" && s.job !== "build-poll")).map(({ job, label, input, icon: Icon }) => (
          <SubmitButton
            key={job}
            name="job"
            value={job}
            variant={status === input ? "primary" : "secondary"}
            title={`Runs the ${job} job for this lead only. It picks the lead up when its status is "${input}".`}
          >
            <Icon />
            {label}
          </SubmitButton>
        ))}
      </div>
    </ActionForm>
  );
}

export function LeadStatusButtons({ leadId, status }: { leadId: number; status: LeadStatus }) {
  return (
    <div className="flex flex-col gap-2">
      <ActionForm action={leadStatusAction} className="flex flex-col gap-2">
        <input type="hidden" name="leadId" value={leadId} />
        <div className="flex flex-wrap gap-2">
          {status === "paused" ? (
            <SubmitButton name="action" value="resume" variant="secondary">
              <Play />
              Resume
            </SubmitButton>
          ) : (
            <SubmitButton name="action" value="pause" variant="secondary">
              <Pause />
              Pause
            </SubmitButton>
          )}
          {status === "failed" ? (
            <SubmitButton name="action" value="retry" variant="secondary">
              <RotateCcw />
              Retry
            </SubmitButton>
          ) : null}
          <SubmitButton name="action" value="replied" variant="secondary" disabled={status === "replied"}>
            <MessageSquare />
            Replied
          </SubmitButton>
          <SubmitButton name="action" value="won" variant="secondary" disabled={status === "won"}>
            <Trophy />
            Won
          </SubmitButton>
          <SubmitButton name="action" value="lost" variant="secondary" disabled={status === "lost"}>
            <X />
            Lost
          </SubmitButton>
        </div>
      </ActionForm>
    </div>
  );
}

export function LeadDangerButtons({ leadId, status, domain }: { leadId: number; status: LeadStatus; domain: string }) {
  return (
    <div className="flex flex-wrap items-start gap-2">
      <ActionForm
        action={suppressLead}
        confirm={`Never contact ${domain} (and its primary email) again?`}
        className="flex flex-col gap-2"
      >
        <input type="hidden" name="leadId" value={leadId} />
        <SubmitButton variant="secondary" disabled={status === "suppressed"}>
          <Ban />
          Add to suppression list
        </SubmitButton>
      </ActionForm>
      <ActionForm action={leadStatusAction} confirm="Delete this lead and its whole history? This cannot be undone." className="flex flex-col gap-2">
        <input type="hidden" name="leadId" value={leadId} />
        <SubmitButton name="action" value="delete" variant="danger">
          <Trash />
          Delete
        </SubmitButton>
      </ActionForm>
    </div>
  );
}

export function NotesForm({ leadId, notes }: { leadId: number; notes: string | null }) {
  return (
    <ActionForm action={saveLeadNotes} className="flex flex-col gap-2">
      <input type="hidden" name="leadId" value={leadId} />
      <Textarea
        name="notes"
        defaultValue={notes ?? ""}
        placeholder="Private notes: call outcomes, who you spoke to, follow-ups…"
        aria-label="Notes"
        className="min-h-28"
      />
      <div>
        <SubmitButton variant="secondary" size="xs">
          Save notes
        </SubmitButton>
      </div>
    </ActionForm>
  );
}
