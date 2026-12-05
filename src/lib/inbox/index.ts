import { and, eq, inArray, or, sql } from "drizzle-orm";
import { ImapFlow, type FetchMessageObject, type MailboxObject, type MessageStructureObject } from "imapflow";
import { db } from "@/db";
import { leads, outreachMessages, type Lead } from "@/db/schema";
import { env } from "@/lib/env";
import { addressOf, mailboxes, type Mailbox } from "@/lib/outreach/email";
import { logEvent, transitionLead } from "@/lib/pipeline/leads";
import { getSetting, saveSetting } from "@/lib/settings";
import type { JobOptions, JobResult, LeadStatus } from "@/lib/types";

/** A reply moves the lead to `replied` only from these. */
const REPLY_FROM: LeadStatus[] = ["contacted", "handoff", "demo_ready", "failed"];
/** No cursor yet (or UIDVALIDITY changed): read this far back. */
const FIRST_RUN_DAYS = 7;
/** Headers plus the top of the body: enough to read a DSN. */
const SOURCE_BYTES = 64 * 1024;
// ponytail: short list, not a full freemail/platform registry; grow it if a domain match misfires.
const NO_DOMAIN_MATCH = new Set(["gmail.com", "googlemail.com", "yahoo.com", "outlook.com", "hotmail.com", "live.com", "icloud.com", "aol.com", "facebook.com", "google.com"]);
const EMAIL_RE = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi;

export type Headers = Map<string, string[]>;

/** Raw message -> lowercase header name -> values, unfolded. */
export function parseHeaders(source: string): Headers {
  const end = source.search(/\r?\n\r?\n/);
  const block = (end < 0 ? source : source.slice(0, end)).replace(/\r?\n[ \t]+/g, " ");
  const headers: Headers = new Map();
  for (const line of block.split(/\r?\n/)) {
    const i = line.indexOf(":");
    if (i <= 0) continue;
    const key = line.slice(0, i).trim().toLowerCase();
    headers.set(key, [...(headers.get(key) ?? []), line.slice(i + 1).trim()]);
  }
  return headers;
}

const header = (h: Headers, name: string) => h.get(name)?.[0] ?? "";

export function isAutoReply(h: Headers, subject: string): boolean {
  const auto = header(h, "auto-submitted").toLowerCase();
  if (auto && auto !== "no") return true;
  if (h.has("x-autoreply") || h.has("x-autorespond") || /auto_reply/i.test(header(h, "precedence"))) return true;
  return /\b(out of (the )?office|automatic reply|auto[- ]?(reply|response)|autoreply|away from (the )?office|on vacation)\b/i.test(subject);
}

export function isBounce(h: Headers, from: string): boolean {
  return /^(mailer-daemon|postmaster)@/i.test(from) || h.has("x-failed-recipients") || /report-type="?delivery-status/i.test(header(h, "content-type"));
}

/** "Delivery incomplete … Gmail will retry": still trying, not a bounce. The real bounce comes later if it fails. */
export function isDelayNotice(source: string, subject: string): boolean {
  return /\(delay\)|delivery incomplete|delayed/i.test(subject) || /^action:\s*delayed/im.test(source) || (/^status:\s*4\.\d+\.\d+/im.test(source) && !/^status:\s*5\./im.test(source));
}

/** Addresses a bounce says failed: X-Failed-Recipients / Final-Recipient, else any address in the body. */
export function bouncedRecipients(source: string, h: Headers, ignore: Set<string> = new Set()): string[] {
  const body = source.slice(Math.max(0, source.search(/\r?\n\r?\n/))).replace(/=\r?\n/g, "");
  let found = [
    ...header(h, "x-failed-recipients").split(","),
    ...[...body.matchAll(/^(?:final|original)-recipient:\s*rfc822;\s*<?([^\s>]+)>?/gim)].map((m) => m[1]),
  ].map((s) => s.trim().toLowerCase()).filter((s) => s.includes("@"));
  if (!found.length) found = (body.match(EMAIL_RE) ?? []).map((s) => s.toLowerCase());
  return [...new Set(found)].filter((a) => !ignore.has(a) && !/^(mailer-daemon|postmaster)@/.test(a));
}

/** "smtp; 550 5.1.1 user unknown" from the DSN, else its Status code. */
export function bounceReason(source: string): string {
  const diag = /^diagnostic-code:\s*(?:smtp;\s*)?(.+)$/im.exec(source)?.[1];
  return (diag ?? /^status:\s*(\d\.\d+\.\d+)/im.exec(source)?.[1] ?? "").trim().slice(0, 200);
}

/** The new part of a reply: drops quoted lines and everything from "On ... wrote:". */
export function snippetOf(text: string, max = 300): string {
  const cut = text.search(/^(On .+wrote:|-{2,} ?Original Message|From: .+)$/im);
  return (cut < 0 ? text : text.slice(0, cut))
    .split(/\r?\n/)
    .filter((l) => !l.startsWith(">"))
    .join(" ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

function textPart(node?: MessageStructureObject): string | undefined {
  if (!node) return;
  if (node.type === "text/plain" && node.disposition !== "attachment") return node.part ?? "1";
  for (const child of node.childNodes ?? []) {
    const part = textPart(child);
    if (part) return part;
  }
}

async function readSnippet(client: ImapFlow, msg: FetchMessageObject): Promise<string> {
  const part = textPart(msg.bodyStructure);
  if (!part) return "";
  const { content } = await client.download(String(msg.uid), part, { uid: true, maxBytes: 20_000 });
  if (!content) return "";
  const chunks: Buffer[] = [];
  for await (const chunk of content) chunks.push(chunk as Buffer);
  return snippetOf(Buffer.concat(chunks).toString("utf8"));
}

/** By In-Reply-To/References, then exact From address, then From domain. */
async function findLead(ids: string[], from: string): Promise<Lead | undefined> {
  const active = inArray(leads.status, REPLY_FROM);
  if (ids.length) {
    const [hit] = await db
      .select({ lead: leads })
      .from(outreachMessages)
      .innerJoin(leads, eq(leads.id, outreachMessages.leadId))
      .where(and(inArray(outreachMessages.providerMessageId, ids), active))
      .limit(1);
    if (hit) return hit.lead;
  }
  const [byEmail] = await db
    .select()
    .from(leads)
    .where(and(active, or(sql`lower(${leads.primaryEmail}) = ${from}`, sql`${leads.emails} @> ${JSON.stringify([from])}::jsonb`)))
    .limit(1);
  if (byEmail) return byEmail;
  const domain = from.split("@")[1];
  if (!domain || NO_DOMAIN_MATCH.has(domain)) return;
  const [byDomain] = await db.select().from(leads).where(and(active, eq(leads.domain, domain))).limit(1);
  return byDomain;
}

/** Fail the sent email row(s), drop the address from the lead, and send the lead back to outreach if that email was its only contact. */
async function handleBounce(source: string, h: Headers, subject: string, ours: Set<string>): Promise<boolean> {
  const recipients = bouncedRecipients(source, h, ours);
  if (!recipients.length) return false;
  const rows = await db
    .select()
    .from(outreachMessages)
    .where(and(eq(outreachMessages.channel, "email"), eq(outreachMessages.status, "sent"), inArray(sql`lower(${outreachMessages.recipient})`, recipients)));
  if (!rows.length) return false;
  const reason = bounceReason(source) || subject || "bounced";
  for (const row of rows) {
    const addr = row.recipient!.toLowerCase();
    await db.update(outreachMessages).set({ status: "failed", error: `bounced: ${reason}` }).where(eq(outreachMessages.id, row.id));
    const [lead] = await db.select().from(leads).where(eq(leads.id, row.leadId));
    if (!lead) continue;
    const emails = lead.emails.filter((e) => e.toLowerCase() !== addr);
    const primaryEmail = lead.primaryEmail?.toLowerCase() === addr ? (emails[0] ?? null) : lead.primaryEmail;
    const [otherSent] = await db
      .select({ id: outreachMessages.id })
      .from(outreachMessages)
      .where(and(eq(outreachMessages.leadId, lead.id), eq(outreachMessages.status, "sent")))
      .limit(1);
    const message = `Email to ${addr} bounced: ${reason}`;
    if (!otherSent && lead.status === "contacted") {
      await transitionLead(lead, "demo_ready", {
        stage: "outreach",
        message: `${message}. Back to demo ready to try another channel`,
        patch: { emails, primaryEmail, contactMethod: null, contactedAt: null },
        data: { recipient: addr, reason },
      });
    } else {
      await db.update(leads).set({ emails, primaryEmail }).where(eq(leads.id, lead.id));
      await logEvent(lead.id, "outreach", "bounce", message, { recipient: addr, reason });
    }
  }
  return true;
}

type Outcome = "replies" | "autoReplies" | "bounces" | null;

async function handle(client: ImapFlow, msg: FetchMessageObject, ours: Set<string>): Promise<Outcome> {
  const source = msg.source?.toString("utf8") ?? "";
  const h = parseHeaders(source);
  const from = (msg.envelope?.from?.[0]?.address ?? "").toLowerCase();
  const subject = msg.envelope?.subject ?? "";
  if (!from || ours.has(from)) return null;
  if (isBounce(h, from)) return !isDelayNotice(source, subject) && (await handleBounce(source, h, subject, ours)) ? "bounces" : null;

  const ids = `${msg.envelope?.inReplyTo ?? ""} ${header(h, "references")}`.match(/<[^>]+>/g) ?? [];
  // provider_message_id is nodemailer's "<id@host>"; accept it without brackets too.
  const lead = await findLead([...ids, ...ids.map((i) => i.slice(1, -1))], from);
  if (!lead) return null;
  if (isAutoReply(h, subject)) {
    await logEvent(lead.id, "outreach", "auto_reply", `Auto-reply from ${from}: ${subject}`, { from, subject });
    return "autoReplies";
  }
  const snippet = await readSnippet(client, msg).catch(() => "");
  await transitionLead(lead, "replied", {
    stage: "outreach",
    message: `Replied by email: ${subject || "(no subject)"}`,
    data: { from, subject, snippet },
  });
  await db
    .update(outreachMessages)
    .set({ status: "skipped", error: "lead replied" })
    .where(and(eq(outreachMessages.leadId, lead.id), eq(outreachMessages.status, "queued")));
  return "replies";
}

/** inbox: read new mail in every MAILBOXES Gmail (read-only, nothing marked or deleted) for replies and bounces. */
export async function runInboxJob(_opts: JobOptions = {}): Promise<JobResult> {
  const boxes = mailboxes();
  if (boxes.length === 0) return { processed: 0, succeeded: 0, failed: 0, message: "No mailboxes (set MAILBOXES)" };
  const sender = await getSetting("sender");
  const ours = new Set([...boxes.map((m) => m.user), sender.email, addressOf(env.MAIL_FROM)].map((a) => a.trim().toLowerCase()).filter(Boolean));
  const result = { processed: 0, succeeded: 0, failed: 0 };
  const counts = { replies: 0, autoReplies: 0, bounces: 0 };
  const errors: string[] = [];
  for (const box of boxes) {
    try {
      await readMailbox(box, ours, result, counts);
    } catch (err) {
      errors.push(`${box.user}: ${err instanceof Error ? (err as { responseText?: string }).responseText ?? err.message : String(err)}`);
    }
  }
  const message = `${result.processed} new message(s): ${counts.replies} replies, ${counts.bounces} bounces, ${counts.autoReplies} auto-replies`;
  if (errors.length === boxes.length) throw new Error(errors.join("; "));
  return { ...result, message: errors.length ? `${message}. Failed: ${errors.join("; ")}` : message };
}

async function readMailbox(
  box: Mailbox,
  ours: Set<string>,
  result: { processed: number; succeeded: number; failed: number },
  counts: Record<NonNullable<Outcome>, number>,
) {
  const client = new ImapFlow({ host: "imap.gmail.com", port: 993, secure: true, auth: box, logger: false });
  await client.connect();
  try {
    const lock = await client.getMailboxLock("INBOX", { readOnly: true });
    try {
      const mb = client.mailbox as MailboxObject;
      const validity = String(mb.uidValidity);
      const cursors = await getSetting("inbox");
      const cursor = cursors[box.user];
      const fresh = cursor?.uidValidity === validity;
      let lastUid = fresh ? cursor.lastUid : mb.uidNext - 1;
      const range = fresh
        ? mb.uidNext > cursor.lastUid + 1 ? `${cursor.lastUid + 1}:*` : null
        : (await client.search({ since: new Date(Date.now() - FIRST_RUN_DAYS * 86_400_000) }, { uid: true })) || null;
      const messages = range && range.length
        ? await client.fetchAll(range, { uid: true, envelope: true, bodyStructure: true, source: { maxLength: SOURCE_BYTES } }, { uid: true })
        : [];
      // "N:*" returns the newest message even when it's below N.
      for (const msg of messages.filter((m) => !fresh || m.uid > cursor.lastUid)) {
        lastUid = Math.max(lastUid, msg.uid);
        result.processed++;
        try {
          const outcome = await handle(client, msg, ours);
          if (outcome) {
            counts[outcome]++;
            result.succeeded++;
          }
        } catch (err) {
          result.failed++;
          console.warn(`[inbox] ${box.user} uid ${msg.uid}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      // Re-read so two mailboxes don't overwrite each other's cursor.
      await saveSetting("inbox", { ...(await getSetting("inbox")), [box.user]: { uidValidity: validity, lastUid } });
    } finally {
      lock.release();
    }
  } finally {
    await client.logout().catch(() => {});
  }
}
