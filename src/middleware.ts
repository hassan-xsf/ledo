import { NextResponse, type NextRequest } from "next/server";

/**
 * HTTP Basic auth for the dashboard (ADMIN_USER / ADMIN_PASSWORD).
 * Machine and public routes are skipped: they authenticate themselves
 * (CRON_SECRET, webhook secret, signed unsubscribe token) or are public.
 * Runs on the Edge runtime, so no Node imports here.
 */

/** Exact paths, or prefixes followed by "/", that bypass Basic auth. */
const PUBLIC_PATHS = [
  "/api/cron",
  "/api/webhooks",
  "/api/health",
  "/api/unsubscribe",
  "/api/leads",
  "/api/stats",
  "/u",
];

function isPublic(pathname: string): boolean {
  return PUBLIC_PATHS.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}

/** Compare without short-circuiting on the first differing character. */
function safeEqual(a: string, b: string): boolean {
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  }
  return diff === 0;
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

export function middleware(req: NextRequest) {
  const rewrite = oneClickRewrite(req);
  if (rewrite) return rewrite;
  if (isPublic(req.nextUrl.pathname)) return NextResponse.next();

  const password = process.env.ADMIN_PASSWORD ?? "";
  const user = process.env.ADMIN_USER || "admin";
  if (!password) {
    if (!warnedOpen) {
      warnedOpen = true;
      console.warn("[auth] ADMIN_PASSWORD is empty: the dashboard is open to anyone who can reach it.");
    }
    return NextResponse.next();
  }

  const creds = decodeBasic(req.headers.get("authorization"));
  if (creds && safeEqual(creds.user, user) && safeEqual(creds.password, password)) {
    return NextResponse.next();
  }
  return new NextResponse("Authentication required", {
    status: 401,
    headers: { "WWW-Authenticate": 'Basic realm="Ledo", charset="UTF-8"' },
  });
}

export const config = {
  // Everything except Next's static assets and favicon/robots.
  matcher: ["/((?!_next/static|_next/image|favicon.ico|robots.txt).*)"],
};
