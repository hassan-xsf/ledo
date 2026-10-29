import { randomUUID } from "node:crypto";
import nodemailer, { type Transporter } from "nodemailer";
import { env } from "@/lib/env";

export interface SendEmailInput {
  to: string;
  subject: string;
  text: string;
  /** Adds List-Unsubscribe (URL + mailto) when given. */
  unsubscribeUrl?: string;
  replyTo?: string;
  headers?: Record<string, string>;
}

let transport: Transporter | null = null;

/** True when SMTP_HOST is set. */
export function smtpConfigured(): boolean {
  return env.SMTP_HOST.trim() !== "";
}

/** Shared SMTP transport, created on first use. */
export function getTransport(): Transporter {
  if (!smtpConfigured()) throw new Error("SMTP is not configured (set SMTP_HOST, SMTP_USER, SMTP_PASS)");
  transport ??= nodemailer.createTransport({
    host: env.SMTP_HOST,
    port: env.SMTP_PORT,
    secure: env.SMTP_SECURE,
    auth: env.SMTP_USER ? { user: env.SMTP_USER, pass: env.SMTP_PASS } : undefined,
    pool: true,
    maxConnections: 2,
    connectionTimeout: 20_000,
    socketTimeout: 30_000,
  });
  return transport;
}

/** "Hassan <hassan@kyne.dev>" -> "hassan@kyne.dev" */
export function addressOf(from: string): string {
  return /<([^>]+)>/.exec(from)?.[1]?.trim() ?? from.trim();
}

function unsubscribeHeaders(url: string | undefined): Record<string, string> {
  if (!url) return {};
  const mailto = `mailto:${addressOf(env.MAIL_FROM)}?subject=unsubscribe`;
  // The middleware routes a plain POST to /u/<token> to the one-click endpoint (RFC 8058).
  return {
    "List-Unsubscribe": `<${url}>, <${mailto}>`,
    "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
  };
}

/**
 * Send a plain-text email from MAIL_FROM and return the provider message id.
 * With OUTREACH_DRY_RUN nothing is sent and a fake "dry-run-…" id is returned.
 */
export async function sendEmail(input: SendEmailInput, opts: { force?: boolean } = {}): Promise<string> {
  if (env.OUTREACH_DRY_RUN && !opts.force) return `dry-run-${randomUUID()}`;
  const info = await getTransport().sendMail({
    from: env.MAIL_FROM,
    to: input.to,
    replyTo: input.replyTo,
    subject: input.subject,
    text: input.text,
    headers: { ...unsubscribeHeaders(input.unsubscribeUrl), ...input.headers },
  });
  const rejected = (info.rejected ?? []) as (string | { address: string })[];
  if (rejected.length) {
    const list = rejected.map((r) => (typeof r === "string" ? r : r.address)).join(", ");
    throw new Error(`Recipient rejected: ${list} (${info.response})`);
  }
  return info.messageId;
}

/**
 * Settings page "send test email": verifies the SMTP login and sends a short
 * message to `to`. Always sends for real (ignores OUTREACH_DRY_RUN). Never throws.
 */
export async function sendTestEmail(to: string): Promise<{ ok: boolean; messageId?: string; error?: string }> {
  try {
    await getTransport().verify();
    const messageId = await sendEmail(
      {
        to,
        subject: "Ledo SMTP test",
        text: `This is a test email from Ledo.\n\nSMTP host: ${env.SMTP_HOST}:${env.SMTP_PORT}\nFrom: ${env.MAIL_FROM}\nSent: ${new Date().toISOString()}`,
      },
      { force: true },
    );
    return { ok: true, messageId };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/** Close pooled SMTP connections (worker shutdown). */
export function closeTransport() {
  transport?.close();
  transport = null;
}
