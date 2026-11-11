import { bearerToken } from "@/app/api/_lib/auth";
import { jsonError } from "@/app/api/_lib/http";
import { verifySession, type Role } from "@/lib/session";
import { getSetting } from "@/lib/settings";

export interface ExtUser {
  user: string;
  role: Role;
}

/** The signed-in extension user, or the error response to return. `/me` passes allowDisabled to report the switch. */
export async function extAuth(req: Request, { allowDisabled = false } = {}): Promise<ExtUser | Response> {
  const account = await verifySession(bearerToken(req) ?? undefined);
  if (!account) return jsonError(401, "Sign in again");
  if (!allowDisabled && !(await getSetting("extension")).enabled) return jsonError(403, "extension_disabled");
  return { user: account.user, role: account.role };
}
