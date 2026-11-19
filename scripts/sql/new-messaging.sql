-- New website-lead outreach copy: no WhatsApp number, yes/no question CTA, no branding claim.
-- Same text as DEFAULT_SETTINGS.emailTemplate / formTemplate in src/lib/settings.ts.
BEGIN;
INSERT INTO settings (key, value) VALUES ('emailTemplate', $json${"subject":"Redesigned website for {{businessName}}","body":"Hey {{firstName}},\n\n{{senderName}} here from {{senderCompany}}. I was looking at the {{businessName}} website and put together a redesigned version, built from your services, business details and reviews.\n\nHere it is: {{demoUrl}}\n\nIt's live and works well on phones. If text or WhatsApp is easier than email, send me your number and I'll message you there.\n\nWould you like me to set it up as your new site?\n\nThanks,\n{{senderName}}\n{{senderCompany}}\n\nDon't want to hear from me again? {{unsubscribeUrl}}"}$json$::jsonb)
  ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now();
INSERT INTO settings (key, value) VALUES ('formTemplate', $json${"subject":"Redesigned website for {{businessName}}","body":"Hi there,

{{senderName}} here from {{senderCompany}}. I was looking at your website and put together a redesigned version of the {{businessName}} site, built from your services, business details and reviews.\n\nHere it is: {{demoUrl}}\n\nYou can reach me at {{senderEmail}}, or if text or WhatsApp is easier, leave your number and I'll message you there.\n\nWould you like me to set it up as your new site?\n\nThanks,\n{{senderName}}"}$json$::jsonb)
  ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now();
COMMIT;
