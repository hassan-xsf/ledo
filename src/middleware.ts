import { NextResponse, type NextRequest } from "next/server";
import { checkLogin, SESSION_COOKIE, verifySession, type Role } from "@/lib/session";

/**
 * Dashboard login: the admin (ADMIN_USER / ADMIN_PASSWORD) plus interns from
 * TEAM_USERS="ali:pass1,sara:pass2", signed in on /login (session cookie, see
 * src/lib/session.ts). A Basic auth header is still accepted for scripts, but
 * the browser is never asked for one. Interns only see the Social queue. The
 * signed-in name is passed on as the x-ledo-user header (used for claims and
 * "sent by"); any client-sent copy is dropped.
 * Machine and public routes are skipped: they authenticate themselves
 * (CRON_SECRET, webhook secret, signed unsubscribe token, extension bearer
 * token) or are public.
 * Runs on the Edge runtime, so no Node imports here.
 */

/** Exact paths, or prefixes followed by "/", that bypass the login. */
const PUBLIC_PATHS = [
  "/api/cron",
  "/api/webhooks",
  "/api/health",
  "/api/unsubscribe",
  "/api/leads",
  "/api/stats",
  "/api/ext",
  "/u",
  "/login",
];

function isPublic(pathname: string): boolean {
  return PUBLIC_PATHS.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}

function decodeBasic(header: string | null): { user: string; password: string } | null {
  const match = header?.match(/^Basic\s+(.+)$/i);
  if (!match) return null;
  try {
    const bytes = Uint8Array.from(atob(match[1].trim()), (c) => c.charCodeAt(0));
    const decoded = new TextDecoder().decode(bytes);
    const i = decoded.indexOf(":");
    return i < 0 ? null : { user: decoded.slice(0, i), password: decoded.slice(i + 1) };
  } catch {
    return null;
  }
}

let warnedOpen = false;

/** Paths an intern may open (prefix match). */
const INTERN_PATHS = ["/social", "/stats"];

/** Continue with the identity headers set (and client-sent ones removed). */
function pass(req: NextRequest, who?: { user: string; role: Role }): NextResponse {
  const headers = new Headers(req.headers);
  headers.delete("x-ledo-user");
  headers.delete("x-ledo-role");
  if (who) {
    headers.set("x-ledo-user", who.user);
    headers.set("x-ledo-role", who.role);
  }
  return NextResponse.next({ request: { headers } });
}

/**
 * RFC 8058 one-click: mail clients POST to the List-Unsubscribe URL (/u/<token>).
 * The page's own form posts there too, but as a server action (Next-Action
 * header), so only plain POSTs are rewritten to the API handler.
 */
function oneClickRewrite(req: NextRequest): NextResponse | null {
  const { pathname } = req.nextUrl;
  if (req.method !== "POST" || !pathname.startsWith("/u/") || req.headers.has("next-action")) return null;
  const url = req.nextUrl.clone();
  url.pathname = `/api/unsubscribe/${pathname.slice(3)}`;
  return NextResponse.rewrite(url);
}

export async function middleware(req: NextRequest) {
  const rewrite = oneClickRewrite(req);
  if (rewrite) return rewrite;
  if (isPublic(req.nextUrl.pathname)) return pass(req);

  if (!process.env.ADMIN_PASSWORD) {
    if (!warnedOpen) {
      warnedOpen = true;
      console.warn("[auth] ADMIN_PASSWORD is empty: the dashboard is open to anyone who can reach it.");
    }
    return pass(req, { user: process.env.ADMIN_USER || "admin", role: "admin" });
  }

  const basic = decodeBasic(req.headers.get("authorization"));
  const account = (await verifySession(req.cookies.get(SESSION_COOKIE)?.value)) ?? (basic && checkLogin(basic.user, basic.password));
  if (account?.role === "admin") return pass(req, account);
  if (account) {
    const { pathname } = req.nextUrl;
    if (!INTERN_PATHS.some((p) => pathname === p || pathname.startsWith(`${p}/`))) {
      return NextResponse.redirect(new URL("/social", origin(req)));
    }
    return pass(req, account);
  }
  if (req.method !== "GET" || req.nextUrl.pathname.startsWith("/api/")) {
    return new NextResponse("Sign in required", { status: 401 });
  }
  const login = new URL("/login", origin(req));
  login.searchParams.set("next", req.nextUrl.pathname + req.nextUrl.search);
  return NextResponse.redirect(login);
}

export const config = {
  // Everything except Next's static assets and favicon/robots.
  matcher: ["/((?!_next/static|_next/image|favicon.ico|robots.txt).*)"],
};

/** Behind nginx, req.url carries the listen address; APP_URL is the public one. */
function origin(req: NextRequest): string {
  return process.env.APP_URL || req.url;
}
