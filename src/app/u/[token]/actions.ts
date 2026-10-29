"use server";

import { redirect } from "next/navigation";
import { unsubscribeByToken } from "@/app/api/_lib/unsubscribe";

/** Form action for /u/[token]. The token is bound in; it is re-verified here. */
export async function unsubscribeAction(token: string, formData: FormData): Promise<void> {
  const includeDomain = formData.get("includeDomain") === "on";
  let target: string;
  try {
    const result = await unsubscribeByToken(token, { includeDomain, via: "page" });
    target = result.ok ? "?done=1" : "";
  } catch (err) {
    console.error("[unsubscribe] page action failed:", err);
    target = "?error=1";
  }
  // redirect() throws, so it must stay outside the try block.
  redirect(`/u/${encodeURIComponent(token)}${target}`);
}
