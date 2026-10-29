import Link from "next/link";
import type { ReactNode } from "react";
import { cn } from "@/components/cn";
import { TONE_CLASSES, type Tone } from "@/components/tones";

export function PageHeader({
  title,
  description,
  actions,
  meta,
}: {
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  meta?: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-3 pb-5 sm:flex-row sm:items-end sm:justify-between">
      <div className="min-w-0">
        <div className="flex items-center gap-2.5">
          <h1 className="text-lg font-semibold tracking-tight text-fg">{title}</h1>
          {meta}
        </div>
        {description ? <p className="mt-1 max-w-2xl text-[13px] text-muted">{description}</p> : null}
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
    </div>
  );
}

export function StatCard({
  label,
  value,
  sub,
  icon,
  tone,
}: {
  label: ReactNode;
  value: ReactNode;
  sub?: ReactNode;
  icon?: ReactNode;
  tone?: Tone;
}) {
  return (
    <div className="rounded-lg border border-border bg-surface px-4 py-3 shadow-panel">
      <div className="flex items-center justify-between gap-2">
        <span className="label">{label}</span>
        {icon ? (
          <span className={cn("[&_svg]:size-3.5", tone ? TONE_CLASSES[tone].text : "text-subtle")}>{icon}</span>
        ) : null}
      </div>
      <div className="num mt-2 text-2xl font-semibold tracking-tight text-fg">{value}</div>
      {sub ? <div className="mt-1 text-xs text-muted">{sub}</div> : null}
    </div>
  );
}

export function EmptyState({
  icon,
  title,
  description,
  action,
  className,
}: {
  icon?: ReactNode;
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("flex flex-col items-center justify-center px-6 py-12 text-center", className)}>
      {icon ? (
        <div className="mb-3 flex size-9 items-center justify-center rounded-lg border border-border bg-surface-2 text-muted [&_svg]:size-4">
          {icon}
        </div>
      ) : null}
      <p className="text-[13px] font-medium text-fg">{title}</p>
      {description ? <p className="mt-1 max-w-sm text-xs text-muted">{description}</p> : null}
      {action ? <div className="mt-4">{action}</div> : null}
    </div>
  );
}

/** Scroll container for wide tables; keeps the sticky header inside the card. */
export function TableWrap({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn("overflow-x-auto", className)}>{children}</div>;
}

export interface TabItem {
  key: string;
  label: ReactNode;
  href: string;
  count?: number;
  tone?: Tone;
}

/** Link-based tabs (filters live in the URL). */
export function LinkTabs({ items, active, className }: { items: TabItem[]; active: string; className?: string }) {
  return (
    <nav className={cn("-mx-1 flex gap-0.5 overflow-x-auto px-1 pb-px", className)} aria-label="Filter">
      {items.map((item) => {
        const isActive = item.key === active;
        return (
          <Link
            key={item.key}
            href={item.href}
            aria-current={isActive ? "page" : undefined}
            className={cn(
              "flex shrink-0 items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors",
              isActive ? "bg-surface-3 text-fg" : "text-muted hover:bg-surface-2 hover:text-fg",
            )}
          >
            {item.tone ? <span className={cn("size-1.5 rounded-full", TONE_CLASSES[item.tone].dot)} aria-hidden /> : null}
            {item.label}
            {item.count !== undefined ? (
              <span className={cn("num text-2xs", isActive ? "text-muted" : "text-subtle")}>{item.count}</span>
            ) : null}
          </Link>
        );
      })}
    </nav>
  );
}

/** Collapsible long text (errors, message bodies). */
export function Expandable({
  summary,
  children,
  className,
}: {
  summary: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <details className={cn("group", className)}>
      <summary className="inline-flex max-w-full items-center gap-1 text-muted hover:text-fg">
        <span className="text-subtle transition-transform group-open:rotate-90" aria-hidden>
          ›
        </span>
        <span className="truncate">{summary}</span>
      </summary>
      <div className="mt-2">{children}</div>
    </details>
  );
}

export function Pre({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <pre
      className={cn(
        "max-h-80 overflow-auto whitespace-pre-wrap break-words rounded-md border border-border bg-bg/70 p-3 font-mono text-xs leading-relaxed text-muted",
        className,
      )}
    >
      {children}
    </pre>
  );
}

export function Kbd({ children }: { children: ReactNode }) {
  return (
    <code className="rounded border border-border bg-surface-2 px-1 py-px font-mono text-2xs text-muted">{children}</code>
  );
}
