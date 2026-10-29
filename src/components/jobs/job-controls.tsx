"use client";

import { Play } from "lucide-react";
import { ActionForm, SubmitButton } from "@/components/ui/action-form";
import { cn } from "@/components/cn";
import { runJobNow, setJobEnabled } from "@/app/actions/jobs";
import type { JobName } from "@/lib/types";

export function RunJobButton({
  job,
  label = "Run now",
  size = "xs",
  className,
}: {
  job: JobName;
  label?: string;
  size?: "xs" | "sm";
  className?: string;
}) {
  return (
    <ActionForm action={runJobNow} className={cn("flex flex-col items-start gap-1.5", className)}>
      <input type="hidden" name="job" value={job} />
      <SubmitButton variant="secondary" size={size} pendingLabel="Running…">
        <Play />
        {label}
      </SubmitButton>
    </ActionForm>
  );
}

/** Switch bound to settings.jobsEnabled[job]. */
export function JobEnabledToggle({ job, enabled }: { job: JobName; enabled: boolean }) {
  return (
    <ActionForm action={setJobEnabled} showMessage={false}>
      <input type="hidden" name="job" value={job} />
      <input type="hidden" name="enabled" value={String(!enabled)} />
      <Switch checked={enabled} label={enabled ? "Enabled: click to disable" : "Disabled: click to enable"} />
    </ActionForm>
  );
}

/** Submit-button styled as a switch; the form carries the next value. */
export function Switch({ checked, label }: { checked: boolean; label: string }) {
  return (
    <button
      type="submit"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      title={label}
      className={cn(
        "relative inline-flex h-[18px] w-8 shrink-0 items-center rounded-full border transition-colors",
        checked ? "border-accent-strong bg-accent-strong" : "border-border-strong bg-surface-3",
      )}
    >
      <span
        className={cn(
          "absolute size-3 rounded-full bg-white shadow transition-transform",
          checked ? "translate-x-[15px]" : "translate-x-[2px] bg-muted",
        )}
      />
    </button>
  );
}
