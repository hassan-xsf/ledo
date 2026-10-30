"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { checkLogin, SESSION_COOKIE, SESSION_DAYS, signSession } from "@/lib/session";

/** Only same-site paths, so ?next= can't send people elsewhere. */
function safeNext(next: unknown): string {
  return typeof next === "string" && next.startsWith("/") && !next.startsWith("//") && !next.startsWith("/\\") ? next : "/";
}

export async function login(form: FormData) {
  const next = safeNext(form.get("next"));
  const account = checkLogin(String(form.get("user") ?? ""), String(form.get("password") ?? ""));
  // ponytail: no rate limit on attempts (Basic auth had none either); add one if the dashboard is exposed publicly.
  if (!account) redirect(`/login?error=1&next=${encodeURIComponent(next)}`);
  (await cookies()).set(SESSION_COOKIE, await signSession(account), {
    httpOnly: true,
    sameSite: "lax",
    secure: (process.env.APP_URL ?? "").startsWith("https://"),
    path: "/",
    maxAge: SESSION_DAYS * 86_400,
  });
  redirect(account.role === "intern" && !next.startsWith("/social") ? "/social" : next);
}

export async function logout() {
  (await cookies()).delete(SESSION_COOKIE);
  redirect("/login");
}
