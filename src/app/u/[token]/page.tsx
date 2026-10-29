import type { Metadata } from "next";
import type { ReactNode } from "react";
import type { Lead } from "@/db/schema";
import { getSetting } from "@/lib/settings";
import { leadForToken } from "@/app/api/_lib/unsubscribe";
import { safeDecode } from "@/app/api/_lib/http";
import { unsubscribeAction } from "./actions";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Unsubscribe",
  robots: { index: false, follow: false },
};

type Props = {
  params: Promise<{ token: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

/** "jane.doe@acme.com" -> "j•••@acme.com" */
function maskEmail(email: string): string {
  const at = email.indexOf("@");
  return at <= 0 ? email : `${email[0]}•••${email.slice(at)}`;
}

function Shell({ title, children }: { title: string; children: ReactNode }) {
  return (
    <main className="flex min-h-screen items-center justify-center bg-neutral-950 px-4 py-16 text-neutral-100">
      <div className="w-full max-w-md rounded-2xl border border-neutral-800 bg-neutral-900 p-8 shadow-xl">
        <h1 className="text-xl font-semibold tracking-tight">{title}</h1>
        <div className="mt-3 space-y-4 text-sm leading-6 text-neutral-400">{children}</div>
      </div>
    </main>
  );
}

async function loadLead(token: string): Promise<{ lead: Lead | null; failed: boolean }> {
  try {
    return { lead: await leadForToken(token), failed: false };
  } catch (err) {
    console.error("[unsubscribe] lookup failed:", err);
    return { lead: null, failed: true };
  }
}

async function senderCompany(): Promise<string> {
  try {
    return (await getSetting("sender")).company;
  } catch {
    return "us";
  }
}

/** Public unsubscribe page linked from every outreach email. */
export default async function UnsubscribePage({ params, searchParams }: Props) {
  const token = safeDecode((await params).token);
  const query = await searchParams;
  const [{ lead, failed }, company] = await Promise.all([loadLead(token), senderCompany()]);

  if (failed || query.error) {
    return (
      <Shell title="Something went wrong">
        <p>We couldn&apos;t process your request right now. Please try again in a few minutes, or just reply to the email and ask to be removed.</p>
      </Shell>
    );
  }

  if (!lead) {
    return (
      <Shell title="Link not valid">
        <p>This unsubscribe link is invalid or incomplete. If you keep getting emails, reply to one and ask to be removed and we&apos;ll take care of it.</p>
      </Shell>
    );
  }

  if (query.done || lead.status === "suppressed") {
    return (
      <Shell title="You're unsubscribed">
        <p>
          <span className="text-neutral-200">{lead.businessName}</span> won&apos;t receive any more messages from {company}.
        </p>
        <p>Sorry for the interruption.</p>
      </Shell>
    );
  }

  const email = lead.primaryEmail ?? lead.emails[0];
  const action = unsubscribeAction.bind(null, token);
  return (
    <Shell title="Unsubscribe">
      <p>
        Stop all messages from {company} to <span className="text-neutral-200">{lead.businessName}</span>
        {email ? (
          <>
            {" "}
            at <span className="font-mono text-neutral-200">{maskEmail(email)}</span>
          </>
        ) : null}
        ?
      </p>
      <form action={action} className="space-y-5 pt-2">
        <label className="flex cursor-pointer items-start gap-3 text-neutral-300">
          <input
            type="checkbox"
            name="includeDomain"
            className="mt-1 h-4 w-4 rounded border-neutral-700 bg-neutral-800 accent-neutral-100"
          />
          <span>
            Also block every address at <span className="font-mono">{lead.domain}</span>
          </span>
        </label>
        <button
          type="submit"
          className="w-full rounded-lg bg-neutral-100 px-4 py-2.5 text-sm font-medium text-neutral-950 transition hover:bg-white focus:outline-none focus-visible:ring-2 focus-visible:ring-neutral-400 focus-visible:ring-offset-2 focus-visible:ring-offset-neutral-900"
        >
          Unsubscribe
        </button>
      </form>
    </Shell>
  );
}
