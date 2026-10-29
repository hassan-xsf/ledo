import { formatNumber } from "@/components/format";
import type { DayCount } from "@/lib/queries/overview";

function niceMax(n: number) {
  if (n <= 4) return 4;
  const pow = 10 ** Math.floor(Math.log10(n));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * pow).find((s) => s * 4 >= n) ?? pow * 10;
  return step * 4;
}

const dayLabel = (iso: string) =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

/**
 * New leads per day (UTC) as CSS bars with a per-bar hover/focus tooltip.
 * Single series, so no legend: the card title names it.
 */
export function LeadsPerDayChart({ data }: { data: DayCount[] }) {
  const max = niceMax(Math.max(0, ...data.map((d) => d.leads)));
  const ticks = [max, max / 2, 0];
  const total = data.reduce((a, d) => a + d.leads, 0);

  return (
    <figure>
      <div className="relative flex h-44">
        {/* y axis + grid */}
        <div className="num flex w-8 shrink-0 flex-col justify-between pb-5 text-right text-2xs text-subtle">
          {ticks.map((t) => (
            <span key={t} className="-translate-y-1/2 first:translate-y-0 last:translate-y-0 leading-none">
              {formatNumber(t)}
            </span>
          ))}
        </div>
        <div className="relative ml-2 flex-1">
          <div className="pointer-events-none absolute inset-x-0 top-0 bottom-5 flex flex-col justify-between">
            {ticks.map((t) => (
              <div key={t} className={t === 0 ? "border-t border-border-strong" : "border-t border-dashed border-border/70"} />
            ))}
          </div>
          <ol className="absolute inset-0 flex items-end gap-[2px]">
            {data.map((d, i) => {
              const h = max ? (d.leads / max) * 100 : 0;
              // Label every third day, anchored on today, so labels never collide.
              const showLabel = (data.length - 1 - i) % 3 === 0;
              return (
                <li key={d.day} className="group relative flex h-full flex-1 flex-col justify-end">
                  <div
                    tabIndex={0}
                    aria-label={`${dayLabel(d.day)}: ${d.leads} new leads, ${d.contacted} contacted`}
                    className="relative mb-5 flex h-[calc(100%-1.25rem)] cursor-default items-end rounded-t-sm outline-none hover:bg-surface-2/60 focus-visible:bg-surface-2/60"
                  >
                    <div
                      className="mx-auto w-full max-w-7 rounded-t-[4px] bg-accent transition-opacity group-hover:opacity-100 sm:w-3/4"
                      style={{ height: `${h}%`, minHeight: d.leads ? 2 : 0, opacity: i === data.length - 1 ? 1 : 0.75 }}
                    />
                    <div className="pointer-events-none absolute bottom-full left-1/2 z-20 mb-1 hidden -translate-x-1/2 whitespace-nowrap rounded-md border border-border-strong bg-surface-3 px-2 py-1.5 text-xs shadow-pop group-hover:block group-focus-within:block">
                      <div className="text-muted">{dayLabel(d.day)}</div>
                      <div className="num mt-0.5 font-medium text-fg">{formatNumber(d.leads)} new</div>
                      <div className="num text-muted">{formatNumber(d.contacted)} contacted</div>
                    </div>
                  </div>
                  <span className="num absolute bottom-0 left-1/2 -translate-x-1/2 whitespace-nowrap text-[10px] leading-4 text-subtle">
                    {showLabel ? dayLabel(d.day) : ""}
                  </span>
                </li>
              );
            })}
          </ol>
        </div>
      </div>
      <figcaption className="sr-only">
        New leads per day for the last {data.length} days, {total} in total.
      </figcaption>
    </figure>
  );
}
