"use client";

import { forwardRef, type ReactNode } from "react";
import { X } from "lucide-react";
import { cn } from "@/components/cn";

/**
 * Native <dialog> styled for the dashboard. Open with ref.current.showModal(),
 * close with ref.current.close(). Esc and the backdrop close it too.
 */
export const Dialog = forwardRef<HTMLDialogElement, { title: ReactNode; description?: ReactNode; children: ReactNode; className?: string }>(
  function Dialog({ title, description, children, className }, ref) {
    return (
      <dialog
        ref={ref}
        onClick={(e) => {
          if (e.target === e.currentTarget) e.currentTarget.close();
        }}
        className={cn(
          "w-[min(440px,calc(100vw-2rem))] rounded-lg border border-border-strong bg-surface p-0 text-fg shadow-pop backdrop:bg-black/60 backdrop:backdrop-blur-[2px]",
          className,
        )}
      >
        <div className="flex items-start justify-between gap-3 border-b border-border px-4 py-3">
          <div className="min-w-0">
            <h2 className="text-[13px] font-semibold">{title}</h2>
            {description ? <p className="mt-0.5 text-xs text-muted">{description}</p> : null}
          </div>
          <form method="dialog">
            <button type="submit" aria-label="Close" className="flex size-6 items-center justify-center rounded text-subtle hover:bg-surface-3 hover:text-fg">
              <X className="size-3.5" />
            </button>
          </form>
        </div>
        <div className="px-4 py-4">{children}</div>
      </dialog>
    );
  },
);
