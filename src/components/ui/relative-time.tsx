"use client";

import { useEffect, useState } from "react";
import { formatFullDateTime, formatRelative, toDate } from "@/components/format";
import { cn } from "@/components/cn";

/** "5m ago" that ticks every 30s; the exact UTC time is in the tooltip. */
export function RelativeTime({ value, className }: { value: Date | string | null | undefined; className?: string }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);
  const d = toDate(value);
  if (!d) return <span className={cn("text-subtle", className)}>—</span>;
  return (
    <time dateTime={d.toISOString()} title={formatFullDateTime(d)} className={cn("whitespace-nowrap", className)} suppressHydrationWarning>
      {formatRelative(d, now)}
    </time>
  );
}
