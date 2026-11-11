import { jsonError } from "@/app/api/_lib/http";
import { checkLogin, signSession } from "@/lib/session";

/** POST { user, password } -> { token }: the extension's sign-in (same accounts as the dashboard). */
export async function POST(req: Request) {
  const body = (await req.json().catch(() => null)) as { user?: unknown; password?: unknown } | null;
  // ponytail: no rate limit, same as the dashboard login; add one if Ledo is exposed publicly.
  const account = checkLogin(String(body?.user ?? ""), String(body?.password ?? ""));
  if (!account) return jsonError(401, "Wrong username or password");
  return Response.json({ ok: true, token: await signSession(account), user: account.user, role: account.role });
}
