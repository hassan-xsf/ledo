"use client";

import { useState } from "react";
import { Check, Copy } from "lucide-react";
import { cn } from "@/components/cn";

export function CopyButton({ value, label = "Copy", className }: { value: string; label?: string; className?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      aria-label={copied ? "Copied" : label}
      title={copied ? "Copied" : label}
      onClick={async (e) => {
        e.stopPropagation();
        try {
          await navigator.clipboard.writeText(value);
          setCopied(true);
          setTimeout(() => setCopied(false), 1400);
        } catch {
          /* clipboard unavailable (insecure context) */
        }
      }}
      className={cn(
        "inline-flex size-5 items-center justify-center rounded text-subtle transition-colors hover:bg-surface-3 hover:text-fg",
        className,
      )}
    >
      {copied ? <Check className="size-3 text-tone-green" /> : <Copy className="size-3" />}
    </button>
  );
}
