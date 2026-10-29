"use client";

import { useEffect } from "react";
import { Database, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";

export default function DashboardError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    console.error(error);
  }, [error]);
  const dbDown = /ECONNREFUSED|connect|database|relation .* does not exist/i.test(error.message);
  return (
    <div className="mx-auto mt-16 max-w-lg rounded-lg border border-border bg-surface p-6 shadow-panel">
      <div className="flex items-center gap-2.5">
        <span className="flex size-8 items-center justify-center rounded-md border border-tone-red/30 bg-tone-red/10 text-tone-red">
          <Database className="size-4" />
        </span>
        <h1 className="text-[15px] font-semibold">{dbDown ? "Can't reach the database" : "Something went wrong"}</h1>
      </div>
      <p className="mt-3 text-[13px] text-muted">
        {dbDown
          ? "Check that Postgres is running and DATABASE_URL is correct, then run the migrations (npm run db:migrate)."
          : "This page failed to load. The error has been logged to the server console."}
      </p>
      <pre className="mt-4 max-h-40 overflow-auto whitespace-pre-wrap rounded-md border border-border bg-bg/70 p-3 font-mono text-xs text-muted">
        {error.message}
        {error.digest ? `\n\ndigest: ${error.digest}` : ""}
      </pre>
      <Button variant="secondary" className="mt-4" onClick={reset}>
        <RotateCcw />
        Try again
      </Button>
    </div>
  );
}
