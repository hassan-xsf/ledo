import { exportLeads, parseLeadFilters } from "@/lib/queries/leads";

export const dynamic = "force-dynamic";

const COLUMNS = [
  ["id", "id"],
  ["business_name", "businessName"],
  ["website", "websiteUrl"],
  ["domain", "domain"],
  ["status", "status"],
  ["failed_stage", "failedStage"],
  ["campaign", "campaignName"],
  ["niche", "niche"],
  ["phone", "phone"],
  ["address", "address"],
  ["primary_email", "primaryEmail"],
  ["emails", "emails"],
  ["contact_form_url", "contactFormUrl"],
  ["has_captcha", "hasCaptcha"],
  ["demo_url", "demoUrl"],
  ["demo_slug", "demoSlug"],
  ["contact_method", "contactMethod"],
  ["attempts", "attempts"],
  ["last_error", "lastError"],
  ["notes", "notes"],
  ["created_at", "createdAt"],
  ["scraped_at", "scrapedAt"],
  ["demo_ready_at", "demoReadyAt"],
  ["contacted_at", "contactedAt"],
  ["updated_at", "updatedAt"],
] as const;

function cell(value: unknown): string {
  if (value == null) return "";
  let s: string;
  if (value instanceof Date) s = value.toISOString();
  else if (Array.isArray(value)) s = value.join("; ");
  else s = String(value);
  // Neutralise spreadsheet formula injection (but leave "+1 512…" phone numbers alone).
  if (/^[=@\t\r]|^[+-](?![\d\s(])/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export async function GET(request: Request) {
  const url = new URL(request.url);
  const filters = parseLeadFilters(Object.fromEntries(url.searchParams));
  const rows = await exportLeads(filters);
  const lines = [COLUMNS.map(([h]) => h).join(",")];
  for (const r of rows) {
    const rec = r as unknown as Record<string, unknown>;
    lines.push(COLUMNS.map(([, key]) => cell(rec[key])).join(","));
  }
  const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-");
  return new Response(`﻿${lines.join("\r\n")}\r\n`, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="ledo-leads-${filters.status ?? "all"}-${stamp}.csv"`,
      "Cache-Control": "no-store",
    },
  });
}
