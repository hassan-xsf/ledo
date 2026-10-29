import Link from "next/link";
import { ArrowRight, CircleAlert, Hammer, Radar, ScanSearch, Send, UserRound } from "lucide-react";
import { cn } from "@/components/cn";
import { StatusPill } from "@/components/ui/status-pill";
import { RelativeTime } from "@/components/ui/relative-time";
import type { ActivityItem } from "@/lib/queries/overview";
import type { PipelineStage } from "@/lib/types";

const STAGE_ICON: Record<PipelineStage, typeof Radar> = {
  discovery: Radar,
  scrape: ScanSearch,
  build: Hammer,
  outreach: Send,
  manual: UserRound,
};

export function ActivityFeed({ items }: { items: ActivityItem[] }) {
  return (
    <ul className="divide-y divide-border/60">
      {items.map((e) => {
        const isError = e.type === "error" || e.toStatus === "failed";
        const Icon = isError ? CircleAlert : (STAGE_ICON[e.stage] ?? UserRound);
        return (
          <li key={e.id} className="flex gap-3 px-4 py-2.5">
            <span
              className={cn(
                "mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-md border",
                isError ? "border-tone-red/30 bg-tone-red/10 text-tone-red" : "border-border bg-surface-2 text-subtle",
              )}
            >
              <Icon className="size-3.5" />
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex items-center justify-between gap-2">
                <Link href={`/leads/${e.leadId}`} className="truncate text-[13px] font-medium text-fg hover:underline">
                  {e.businessName}
                </Link>
                <RelativeTime value={e.createdAt} className="shrink-0 text-2xs text-subtle" />
              </div>
              <p className={cn("mt-0.5 line-clamp-2 text-xs", isError ? "text-tone-red/90" : "text-muted")}>{e.message}</p>
              {e.toStatus ? (
                <div className="mt-1.5 flex items-center gap-1.5">
                  {e.fromStatus ? (
                    <>
                      <StatusPill status={e.fromStatus} />
                      <ArrowRight className="size-3 text-subtle" />
                    </>
                  ) : null}
                  <StatusPill status={e.toStatus} />
                </div>
              ) : null}
            </div>
          </li>
        );
      })}
    </ul>
  );
}
