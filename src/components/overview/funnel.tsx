import Link from "next/link";
import { formatNumber, formatPercent } from "@/components/format";
import type { FunnelStage } from "@/lib/queries/overview";

/**
 * Horizontal funnel: bar length = leads that reached the stage, relative to
 * the top. Step % is conversion from the previous stage.
 */
export function Funnel({ stages }: { stages: FunnelStage[] }) {
  const top = stages[0]?.reached ?? 0;
  return (
    <ol className="flex flex-col gap-2.5">
      {stages.map((s, i) => {
        const prev = i === 0 ? null : stages[i - 1].reached;
        const width = top ? Math.max(1.5, (s.reached / top) * 100) : 0;
        const href = s.key === "replied" ? "/leads?status=replied" : `/leads?status=${s.key}`;
        return (
          <li key={s.key} className="grid grid-cols-[6.5rem_1fr_auto] items-center gap-3 sm:grid-cols-[8rem_1fr_10rem]">
            <Link href={href} className="truncate text-[13px] text-muted hover:text-fg">
              {s.label}
            </Link>
            <div className="relative h-6 rounded bg-surface-2" title={`${s.reached} reached · ${s.current} here now`}>
              <div
                className="absolute inset-y-0 left-0 rounded bg-accent/80"
                style={{ width: `${width}%`, opacity: 1 - i * 0.1 }}
              />
              <span className="num absolute inset-y-0 left-2 flex items-center text-xs font-medium text-white mix-blend-normal [text-shadow:0_1px_2px_rgb(0_0_0/0.5)]">
                {formatNumber(s.reached)}
              </span>
            </div>
            <div className="num flex items-center justify-end gap-3 text-xs">
              <span className="text-subtle" title="Currently in this stage">
                {formatNumber(s.current)} now
              </span>
              <span className={prev === null ? "w-11 text-right text-subtle" : "w-11 text-right text-fg"} title="Conversion from previous stage">
                {prev === null ? "—" : formatPercent(s.reached, prev)}
              </span>
            </div>
          </li>
        );
      })}
    </ol>
  );
}
