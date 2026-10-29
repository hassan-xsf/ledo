"use client";

import { Upload } from "lucide-react";
import { ActionForm, SubmitButton } from "@/components/ui/action-form";
import { Field, Input, Select, Textarea } from "@/components/ui/input";
import { Kbd } from "@/components/ui/misc";
import { importLeadsCsv } from "@/app/actions/leads";

export function ImportLeadsForm({ campaigns }: { campaigns: { id: number; name: string }[] }) {
  return (
    <ActionForm action={importLeadsCsv} resetOnSuccess className="grid gap-4 lg:grid-cols-[1fr_1fr_auto] lg:items-end">
      <Field label="CSV file" htmlFor="import-file" hint={<>Columns: <Kbd>business_name</Kbd> <Kbd>website</Kbd> and optional <Kbd>phone</Kbd> <Kbd>address</Kbd> <Kbd>niche</Kbd></>}>
        <Input
          id="import-file"
          name="file"
          type="file"
          accept=".csv,text/csv"
          className="h-auto py-1.5 text-xs file:mr-3 file:rounded file:border-0 file:bg-surface-3 file:px-2 file:py-1 file:text-xs file:text-fg"
        />
      </Field>
      <Field label="Assign to campaign" htmlFor="import-campaign" hint="Optional. Leads take the campaign's niche.">
        <Select id="import-campaign" name="campaignId" defaultValue="">
          <option value="">No campaign</option>
          {campaigns.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </Select>
      </Field>
      <div className="flex lg:pb-5">
        <SubmitButton pendingLabel="Importing…">
          <Upload />
          Import
        </SubmitButton>
      </div>
      <details className="lg:col-span-3">
        <summary className="text-xs text-muted hover:text-fg">Or paste CSV text</summary>
        <Textarea
          name="csv"
          className="mt-2 font-mono text-xs"
          placeholder={"business_name,website,phone\nSophora Landscape,sophoralandscape.com,+1 512 555 0100"}
        />
      </details>
    </ActionForm>
  );
}
