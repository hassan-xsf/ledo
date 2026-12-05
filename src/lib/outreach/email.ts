import { randomUUID } from "node:crypto";
import { resolveMx } from "node:dns/promises";
import nodemailer, { type Transporter } from "nodemailer";
import { env } from "@/lib/env";

/** False only when DNS says the domain has no MX record (or doesn't exist); a DNS hiccup counts as yes. */
export async function acceptsMail(email: string): Promise<boolean> {
  try {
    return (await resolveMx(email.split("@")[1] ?? "")).length > 0;
  } catch (err) {
    return !["ENODATA", "ENOTFOUND"].includes((err as NodeJS.ErrnoException).code ?? "");
  }
}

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

/** A Gmail account used to send outreach and read its replies (SMTP + IMAP with one app password). */
export interface Mailbox {
  user: string;
  pass: string;
  /** Sender's first name for this account ("James"); replaces MAIL_FROM's first name in From and the email text. */
  name?: string;
}

/** MAILBOXES="a@gmail.com:app pass,James=b@gmail.com:app pass". Spaces in the app password are dropped. */
export function mailboxes(): Mailbox[] {
  return env.MAILBOXES.split(",")
    .map((entry) => {
      const eq = entry.indexOf("=");
      const at = entry.indexOf("@");
      const name = eq > 0 && eq < at ? entry.slice(0, eq).trim() : undefined;
      const rest = name ? entry.slice(eq + 1) : entry;
      const i = rest.indexOf(":");
      return { user: rest.slice(0, i).trim().toLowerCase(), pass: rest.slice(i + 1).replace(/\s+/g, ""), name };
    })
    .filter((m) => m.user.includes("@") && m.pass);
}

const mailboxTransports = new Map<string, Transporter>();
// ponytail: in-memory round robin per process (web + worker each keep their own); count sends per mailbox if they drift.
let nextMailbox = 0;

function mailboxTransport(m: Mailbox): Transporter {
  let t = mailboxTransports.get(m.user);
  if (!t) {
    t = nodemailer.createTransport({ host: "smtp.gmail.com", port: 465, secure: true, auth: m, connectionTimeout: 20_000, socketTimeout: 30_000 });
    mailboxTransports.set(m.user, t);
  }
  return t;
}

/** True when SMTP_HOST is set or MAILBOXES has an account. */
export function smtpConfigured(): boolean {
  return env.SMTP_HOST.trim() !== "" || mailboxes().length > 0;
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

/** "Hassan <hello@kyne.dev>" -> "hello@kyne.dev" */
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
 * Send a plain-text email and return the provider message id. With MAILBOXES set it goes out from the next Gmail in
 * turn (Reply-To that Gmail, so the inbox job sees the reply; a failing account passes to the next one), else from
 * MAIL_FROM over SMTP_HOST. With OUTREACH_DRY_RUN nothing is sent and a fake "dry-run-…" id is returned.
 */
export async function sendEmail(input: SendEmailInput, opts: { force?: boolean; via?: "smtp" | "mailbox" } = {}): Promise<string> {
  if (env.OUTREACH_DRY_RUN && !opts.force) return `dry-run-${randomUUID()}`;
  const boxes = mailboxes();
  if (boxes.length === 0 || opts.via === "smtp") return deliver(getTransport(), env.MAIL_FROM, input.replyTo, input);
  const name = /^"?([^"<]+?)"?\s*</.exec(env.MAIL_FROM)?.[1] ?? "";
  let lastError: unknown;
  for (let i = 0; i < boxes.length; i++) {
    const m = boxes[nextMailbox++ % boxes.length];
    // "Hassan from Kyne.dev" -> "James from Kyne.dev", and the sign-off in the text too, so From and body agree.
    const first = name.split(/\s+/)[0];
    const swap = (t: string) => (m.name && first ? t.replace(new RegExp(`\\b${first}\\b`, "g"), m.name) : t);
    try {
      return await deliver(mailboxTransport(m), name ? `"${swap(name)}" <${m.user}>` : m.user, m.user, { ...input, subject: swap(input.subject), text: swap(input.text) });
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError;
}

async function deliver(t: Transporter, from: string, replyTo: string | undefined, input: SendEmailInput): Promise<string> {
  const info = await t.sendMail({
    from,
    to: input.to,
    replyTo,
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
    const boxes = mailboxes();
    if (boxes.length) await Promise.all(boxes.map((m) => mailboxTransport(m).verify()));
    else await getTransport().verify();
    const messageId = await sendEmail(
      {
        to,
        subject: "Ledo SMTP test",
        text: `This is a test email from Ledo.\n\n${boxes.length ? `Mailboxes: ${boxes.map((m) => m.user).join(", ")}` : `SMTP host: ${env.SMTP_HOST}:${env.SMTP_PORT}\nFrom: ${env.MAIL_FROM}`}\nSent: ${new Date().toISOString()}`,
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
  for (const t of mailboxTransports.values()) t.close();
  mailboxTransports.clear();
}
