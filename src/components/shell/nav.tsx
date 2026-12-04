"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { AtSign, BarChart3, FlaskConical, LayoutDashboard, Megaphone, Menu, Send, Settings, Timer, Users, X } from "lucide-react";
import { cn } from "@/components/cn";

const NAV = [
  { href: "/", label: "Overview", icon: LayoutDashboard },
  { href: "/campaign", label: "Campaign", icon: FlaskConical },
  { href: "/social", label: "Social leads", icon: AtSign },
  { href: "/stats", label: "Stats", icon: BarChart3 },
  { href: "/leads", label: "Website leads", icon: Users },
  { href: "/campaigns", label: "Campaigns", icon: Megaphone },
  { href: "/jobs", label: "Jobs", icon: Timer },
  { href: "/outreach", label: "Outreach", icon: Send },
  { href: "/settings", label: "Settings", icon: Settings },
] as const;

function isActive(pathname: string, href: string) {
  return href === "/" ? pathname === "/" : pathname === href || pathname.startsWith(`${href}/`);
}

function Wordmark() {
  return (
    <Link href="/" className="flex items-center gap-2 rounded-md px-1 py-0.5">
      <span className="relative flex size-6 items-center justify-center rounded-md bg-accent-strong shadow-panel">
        <span className="absolute inset-[5px] rounded-[3px] border-2 border-white/90 border-r-transparent border-t-transparent" />
      </span>
      <span className="text-[15px] font-semibold tracking-tight text-fg">Ledo</span>
    </Link>
  );
}

function DryRunBadge({ dryRun }: { dryRun: boolean }) {
  if (!dryRun) {
    return (
      <span
        title="OUTREACH_DRY_RUN=false: messages are really sent"
        className="inline-flex h-5 items-center gap-1 rounded border border-tone-green/30 bg-tone-green/10 px-1.5 font-mono text-[10px] font-medium uppercase tracking-wider text-tone-green"
      >
        <span className="size-1.5 rounded-full bg-tone-green" />
        Live
      </span>
    );
  }
  return (
    <span
      title="OUTREACH_DRY_RUN is on: outreach is logged but nothing is sent"
      className="inline-flex h-5 items-center rounded border border-tone-amber/30 bg-tone-amber/10 px-1.5 font-mono text-[10px] font-medium uppercase tracking-wider text-tone-amber"
    >
      Dry run
    </span>
  );
}

function NavLinks({ pathname, onNavigate, intern }: { pathname: string; onNavigate?: () => void; intern: boolean }) {
  return (
    <ul className="flex flex-col gap-0.5">
      {NAV.filter((n) => !intern || n.href === "/social" || n.href === "/stats").map(({ href, label, icon: Icon }) => {
        const active = isActive(pathname, href);
        return (
          <li key={href}>
            <Link
              href={href}
              onClick={onNavigate}
              aria-current={active ? "page" : undefined}
              className={cn(
                "group flex h-8 items-center gap-2.5 rounded-md px-2.5 text-[13px] font-medium transition-colors",
                active ? "bg-surface-3 text-fg" : "text-muted hover:bg-surface-2 hover:text-fg",
              )}
            >
              <Icon className={cn("size-4", active ? "text-accent" : "text-subtle group-hover:text-muted")} />
              {label}
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

export function Sidebar({ dryRun, footer, intern = false }: { dryRun: boolean; footer?: React.ReactNode; intern?: boolean }) {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  useEffect(() => setOpen(false), [pathname]);

  return (
    <>
      {/* Desktop sidebar */}
      <aside className="sticky top-0 hidden h-screen w-56 shrink-0 flex-col border-r border-border bg-surface/60 px-3 py-4 lg:flex">
        <div className="flex items-center justify-between px-1">
          <Wordmark />
          <DryRunBadge dryRun={dryRun} />
        </div>
        <nav className="mt-6" aria-label="Main">
          <NavLinks pathname={pathname} intern={intern} />
        </nav>
        <div className="mt-auto px-1 text-2xs text-subtle">{footer}</div>
      </aside>

      {/* Mobile top bar */}
      <header className="sticky top-0 z-30 border-b border-border bg-bg/90 backdrop-blur lg:hidden">
        <div className="flex h-12 items-center justify-between px-4">
          <div className="flex items-center gap-2.5">
            <Wordmark />
            <DryRunBadge dryRun={dryRun} />
          </div>
          <button
            type="button"
            onClick={() => setOpen((v) => !v)}
            aria-expanded={open}
            aria-label={open ? "Close menu" : "Open menu"}
            className="flex size-8 items-center justify-center rounded-md text-muted hover:bg-surface-2 hover:text-fg"
          >
            {open ? <X className="size-4" /> : <Menu className="size-4" />}
          </button>
        </div>
        {open ? (
          <nav className="border-t border-border px-3 py-2" aria-label="Main">
            <NavLinks pathname={pathname} onNavigate={() => setOpen(false)} intern={intern} />
          </nav>
        ) : null}
      </header>
    </>
  );
}
