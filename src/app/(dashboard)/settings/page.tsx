import type { Metadata } from "next";
import type { ReactNode } from "react";
import { Ban, FileText, Gauge, Mail, Send, Sparkles, UserRound } from "lucide-react";
import { AiSettingsForm, LimitsForm, SenderForm, SuppressionManager, TestEmailForm } from "@/components/settings/settings-forms";
import { TemplateEditor } from "@/components/settings/template-editor";
import { Card, CardHeader } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/misc";
import { DryRunBadge } from "@/components/ui/status-pill";
import { listSuppressions } from "@/lib/queries/outreach";
import { getSettings } from "@/lib/settings";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Settings" };

const SECTIONS = [
  ["sender", "Sender"],
  ["ai", "AI"],
  ["email-template", "Email template"],
  ["form-template", "Form template"],
  ["limits", "Limits"],
  ["suppression", "Suppression list"],
  ["test-email", "Test email"],
] as const;

function Section({ id, title, description, icon, children, actions }: { id: string; title: string; description: ReactNode; icon: ReactNode; children: ReactNode; actions?: ReactNode }) {
  return (
    <Card id={id} className="scroll-mt-6">
      <CardHeader title={title} description={description} icon={icon} actions={actions} />
      <div className="px-4 py-4">{children}</div>
    </Card>
  );
}

export default async function SettingsPage() {
  const [settings, suppressionList] = await Promise.all([getSettings(), listSuppressions()]);
  const { sender } = settings;
  const appUrl = (process.env.APP_URL ?? "http://localhost:3000").replace(/\/$/, "");
  const dryRun = process.env.OUTREACH_DRY_RUN !== "false";
  const aiStatus = process.env.AI_MOCK !== "false" ? "AI: mock" : `AI: ${process.env.AI_MODEL || "default"}`;
  const sample: Record<string, string> = {
    firstName: "Maria",
    businessName: "Sophora Landscape & Design",
    demoUrl: "https://sophora-landscape-demo.kyne.dev",
    niche: "landscaping",
    city: "Austin",
    senderName: sender.name,
    senderCompany: sender.company,
    senderEmail: sender.email,
    senderWhatsapp: sender.whatsapp,
    unsubscribeUrl: `${appUrl}/u/sample-token`,
  };

  return (
    <>
      <PageHeader title="Settings" description="Sender identity, message templates, pacing limits and who must never be contacted." />

      <nav aria-label="Settings sections" className="-mt-1 mb-4 flex gap-1 overflow-x-auto">
        {SECTIONS.map(([id, label]) => (
          <a key={id} href={`#${id}`} className="shrink-0 rounded-md px-2.5 py-1.5 text-xs text-muted hover:bg-surface-2 hover:text-fg">
            {label}
          </a>
        ))}
      </nav>

      <div className="flex flex-col gap-4">
        <Section id="sender" title="Sender profile" icon={<UserRound />} description="Who the pitch comes from. Used in templates and to fill contact forms.">
          <SenderForm sender={sender} />
        </Section>

        <Section
          id="ai"
          title="AI"
          icon={<Sparkles />}
          description="Personalised pitches and smarter contact-form handling. The templates below are the fallback."
          actions={
            <span
              className="rounded border border-border-strong bg-surface-2 px-1.5 py-0.5 font-mono text-2xs text-muted"
              title="Set by AI_MOCK and AI_MODEL in the environment"
            >
              {aiStatus}
            </span>
          }
        >
          <AiSettingsForm ai={settings.ai} />
        </Section>

        <Section id="email-template" title="Email template" icon={<Mail />} description="Sent when there is no usable contact form, or as the fallback after a form fails.">
          <TemplateEditor settingKey="emailTemplate" subject={settings.emailTemplate.subject} body={settings.emailTemplate.body} sample={sample} />
        </Section>

        <Section
          id="form-template"
          title="Contact form template"
          icon={<FileText />}
          description="Shorter copy typed into the lead's own contact form. No unsubscribe link."
        >
          <TemplateEditor
            settingKey="formTemplate"
            subject={settings.formTemplate.subject}
            body={settings.formTemplate.body}
            sample={sample}
            hideKeys={["unsubscribeUrl"]}
          />
        </Section>

        <Section id="limits" title="Limits" icon={<Gauge />} description="Pacing for each job. Lower numbers mean slower, safer runs.">
          <LimitsForm limits={settings.limits} />
        </Section>

        <Section
          id="suppression"
          title="Suppression list"
          icon={<Ban />}
          description="Emails and domains that are never contacted. Outreach checks this list before every send."
          actions={<span className="num text-xs text-muted">{suppressionList.length}</span>}
        >
          <SuppressionManager items={suppressionList} />
        </Section>

        <Section
          id="test-email"
          title="Send test email"
          icon={<Send />}
          description="Verifies the SMTP login and sends a short test message, to check delivery before going live."
          actions={dryRun ? <DryRunBadge className="opacity-80" /> : null}
        >
          <TestEmailForm defaultTo={sender.email} />
          <p className="mt-2 text-2xs text-subtle">Test emails always send for real, even while outreach is in dry-run mode.</p>
        </Section>
      </div>
    </>
  );
}
