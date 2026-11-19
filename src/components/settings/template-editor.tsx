"use client";

import { useRef, useState } from "react";
import { Save } from "lucide-react";
import { ActionForm, SubmitButton } from "@/components/ui/action-form";
import { Field, Input, Textarea } from "@/components/ui/input";
import { cn } from "@/components/cn";
import { saveTemplate } from "@/app/actions/settings";

export const PLACEHOLDERS: { key: string; help: string }[] = [
  { key: "firstName", help: "Contact's first name, if known (else empty)" },
  { key: "businessName", help: "The lead's business name" },
  { key: "demoUrl", help: "Link to the demo site (required)" },
  { key: "niche", help: "e.g. landscaping" },
  { key: "city", help: "City from the lead's address" },
  { key: "senderName", help: "Sender profile name" },
  { key: "senderCompany", help: "Sender profile company" },
  { key: "senderEmail", help: "Sender profile email" },
  { key: "senderWhatsapp", help: "Sender WhatsApp number" },
  { key: "unsubscribeUrl", help: "One-click unsubscribe link (email only)" },
];

/** Mirrors renderTemplate in src/lib/settings.ts (which is server-only). */
function render(template: string, vars: Record<string, string>) {
  return template.replace(/\{\{\s*(\w+)\s*\}\}/g, (_, k: string) => vars[k] ?? "");
}

export function TemplateEditor({
  settingKey,
  subject,
  body,
  sample,
  hideKeys = [],
}: {
  settingKey: "emailTemplate" | "formTemplate" | "followUpTemplate";
  subject: string;
  body: string;
  sample: Record<string, string>;
  hideKeys?: string[];
}) {
  const [s, setS] = useState(subject);
  const [b, setB] = useState(body);
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  const subjectRef = useRef<HTMLInputElement>(null);
  const lastFocused = useRef<"subject" | "body">("body");
  const missingDemo = !b.includes("{{demoUrl}}");
  const unknown = [...b.matchAll(/\{\{\s*(\w+)\s*\}\}/g), ...s.matchAll(/\{\{\s*(\w+)\s*\}\}/g)]
    .map((m) => m[1])
    .filter((k) => !PLACEHOLDERS.some((p) => p.key === k));

  const insert = (key: string) => {
    const token = `{{${key}}}`;
    const target = lastFocused.current === "subject" ? subjectRef.current : bodyRef.current;
    const setter = lastFocused.current === "subject" ? setS : setB;
    const value = lastFocused.current === "subject" ? s : b;
    if (!target) return;
    const start = target.selectionStart ?? value.length;
    const end = target.selectionEnd ?? value.length;
    const next = value.slice(0, start) + token + value.slice(end);
    setter(next);
    requestAnimationFrame(() => {
      target.focus();
      target.setSelectionRange(start + token.length, start + token.length);
    });
  };

  return (
    <ActionForm action={saveTemplate} className="grid gap-4 lg:grid-cols-2">
      <input type="hidden" name="key" value={settingKey} />
      <div className="flex min-w-0 flex-col gap-3">
        <Field label="Subject" htmlFor={`${settingKey}-subject`} hint={settingKey === "formTemplate" ? "Used when the form has a subject field." : undefined}>
          <Input
            ref={subjectRef}
            id={`${settingKey}-subject`}
            name="subject"
            value={s}
            onChange={(e) => setS(e.target.value)}
            onFocus={() => (lastFocused.current = "subject")}
            required
          />
        </Field>
        <Field label="Body" htmlFor={`${settingKey}-body`}>
          <Textarea
            ref={bodyRef}
            id={`${settingKey}-body`}
            name="body"
            value={b}
            onChange={(e) => setB(e.target.value)}
            onFocus={() => (lastFocused.current = "body")}
            className="min-h-72 font-mono text-xs"
            required
          />
        </Field>
        <div>
          <p className="label mb-1.5">Placeholders · click to insert</p>
          <ul className="flex flex-wrap gap-1.5">
            {PLACEHOLDERS.filter((p) => !hideKeys.includes(p.key)).map((p) => (
              <li key={p.key}>
                <button
                  type="button"
                  onClick={() => insert(p.key)}
                  title={p.help}
                  className={cn(
                    "rounded border px-1.5 py-0.5 font-mono text-2xs transition-colors hover:border-accent/60 hover:text-fg",
                    p.key === "demoUrl" ? "border-accent/40 text-accent" : "border-border-strong text-muted",
                  )}
                >
                  {`{{${p.key}}}`}
                </button>
              </li>
            ))}
          </ul>
        </div>
        {missingDemo ? <p className="text-xs text-tone-amber">The body must contain {"{{demoUrl}}"} to save.</p> : null}
        {unknown.length ? (
          <p className="text-xs text-tone-amber">
            Unknown placeholder{unknown.length > 1 ? "s" : ""} will render empty: {[...new Set(unknown)].map((k) => `{{${k}}}`).join(", ")}
          </p>
        ) : null}
        <div className="flex items-center gap-3">
          <SubmitButton disabled={missingDemo} pendingLabel="Saving…">
            <Save />
            Save template
          </SubmitButton>
          {s !== subject || b !== body ? <span className="text-xs text-subtle">Unsaved changes</span> : null}
        </div>
      </div>

      <div className="flex min-w-0 flex-col gap-1.5">
        <span className="text-xs font-medium text-muted">Live preview · sample lead</span>
        <div className="flex-1 overflow-hidden rounded-md border border-border bg-bg/60">
          <div className="border-b border-border px-3 py-2 text-xs">
            <span className="text-subtle">Subject </span>
            <span className="font-medium text-fg">{render(s, sample) || <em className="text-subtle">empty</em>}</span>
          </div>
          <div className="whitespace-pre-wrap break-words px-3 py-3 text-[13px] leading-relaxed text-fg/90">{render(b, sample)}</div>
        </div>
        <p className="text-2xs text-subtle">
          Sample: {sample.businessName}, {sample.city}. First name is empty when the scraper can't find one, so write greetings that still read well.
        </p>
      </div>
    </ActionForm>
  );
}
