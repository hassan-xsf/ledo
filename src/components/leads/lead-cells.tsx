import { ExternalLink, FileText, Mail, ShieldAlert, TriangleAlert } from "lucide-react";
import { cn } from "@/components/cn";
import { ensureUrl, hostOf } from "@/components/format";

export function DomainLink({ url, domain, className }: { url: string; domain?: string; className?: string }) {
  return (
    <a
      href={ensureUrl(url)}
      target="_blank"
      rel="noreferrer noopener"
      className={cn("inline-flex max-w-full items-center gap-1 font-mono text-xs text-muted hover:text-accent", className)}
    >
      <span className="truncate">{domain ?? hostOf(url)}</span>
      <ExternalLink className="size-3 shrink-0 opacity-60" />
    </a>
  );
}

/** Email + form + captcha indicators for one lead. */
export function ContactCell({
  primaryEmail,
  emailCount,
  hasForm,
  hasCaptcha,
}: {
  primaryEmail: string | null;
  emailCount: number;
  hasForm: boolean;
  hasCaptcha: boolean;
}) {
  if (!primaryEmail && !emailCount && !hasForm) return <span className="text-xs text-subtle">none found</span>;
  return (
    <div className="flex min-w-0 items-center gap-2">
      {primaryEmail || emailCount ? (
        <span className="flex min-w-0 items-center gap-1 text-xs text-fg" title={primaryEmail ?? `${emailCount} emails`}>
          <Mail className="size-3.5 shrink-0 text-subtle" />
          <span className="truncate font-mono">{primaryEmail ?? `${emailCount} found`}</span>
          {emailCount > 1 ? <span className="num shrink-0 text-2xs text-subtle">+{emailCount - 1}</span> : null}
        </span>
      ) : null}
      {hasForm ? (
        <span
          title={hasCaptcha ? "Contact form protected by a captcha" : "Contact form found"}
          className={cn(
            "inline-flex shrink-0 items-center gap-0.5 rounded px-1 py-px text-2xs",
            hasCaptcha ? "bg-tone-amber/10 text-tone-amber" : "bg-surface-3 text-muted",
          )}
        >
          {hasCaptcha ? <ShieldAlert className="size-3" /> : <FileText className="size-3" />}
          form
        </span>
      ) : null}
    </div>
  );
}

export function AttemptsCell({
  attempts,
  lastError,
  failedStage,
}: {
  attempts: number;
  lastError: string | null;
  failedStage: string | null;
}) {
  if (!attempts && !lastError) return <span className="num text-xs text-subtle">0</span>;
  return (
    <span
      className={cn("inline-flex items-center gap-1 text-xs", lastError ? "text-tone-red" : "text-muted")}
      title={lastError ? `${failedStage ? `[${failedStage}] ` : ""}${lastError}` : undefined}
    >
      {lastError ? <TriangleAlert className="size-3.5" /> : null}
      <span className="num">{attempts}</span>
      {failedStage ? <span className="text-2xs text-tone-red/80">{failedStage}</span> : null}
    </span>
  );
}
