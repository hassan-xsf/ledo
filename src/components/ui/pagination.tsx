import Link from "next/link";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { cn } from "@/components/cn";
import { formatNumber } from "@/components/format";

/**
 * Prev/next pagination that preserves the current query string.
 * `params` is the current searchParams minus `page`.
 */
export function Pagination({
  page,
  pageSize,
  total,
  basePath,
  params,
}: {
  page: number;
  pageSize: number;
  total: number;
  basePath: string;
  params: Record<string, string | undefined>;
}) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const from = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const to = Math.min(total, page * pageSize);
  const href = (p: number) => {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v) qs.set(k, v);
    if (p > 1) qs.set("page", String(p));
    const s = qs.toString();
    return s ? `${basePath}?${s}` : basePath;
  };

  const linkClass = (disabled: boolean) =>
    cn(
      "inline-flex h-7 items-center gap-1 rounded-md border border-border-strong bg-surface-2 px-2 text-xs text-fg transition-colors hover:bg-surface-3",
      disabled && "pointer-events-none opacity-40",
    );

  return (
    <div className="flex items-center justify-between gap-3 border-t border-border px-4 py-2.5 text-xs text-muted">
      <span className="num">
        {formatNumber(from)}–{formatNumber(to)} of {formatNumber(total)}
      </span>
      <div className="flex items-center gap-2">
        <span className="num hidden sm:inline">
          Page {page} / {pages}
        </span>
        <Link href={href(page - 1)} className={linkClass(page <= 1)} aria-disabled={page <= 1} aria-label="Previous page">
          <ChevronLeft className="size-3.5" />
          Prev
        </Link>
        <Link href={href(page + 1)} className={linkClass(page >= pages)} aria-disabled={page >= pages} aria-label="Next page">
          Next
          <ChevronRight className="size-3.5" />
        </Link>
      </div>
    </div>
  );
}
