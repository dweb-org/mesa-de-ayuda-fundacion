// Refreshes the Supabase session cookie and sends signed-out visitors of staff
// routes to /login. A convenience only (SEC-NEXT-005): every staff page checks
// is_staff() where it loads data, every staff action checks it again, and RLS
// limits what any session reads.
// Session limits (spec §5.5, TASK-020): a request to a staff path (pages and
// the server actions posted to them) is activity, so a valid
// staff_session_limit cookie of the signed-in user is re-signed with a new
// last-activity time. An invalid, idle or expired one is left as it is: the
// page's check signs the session out (staff-pages.ts).
import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { nowSeconds, readSessionLimit, SESSION_COOKIE, SESSION_COOKIE_ATTRIBUTES, signSessionLimit } from "@/server/session-limit";
import { SESSION_COOKIE_OPTIONS, supabasePublicEnv } from "@/server/supabase-config";

const STAFF_PATHS = [/^\/$/, /^\/inbox(\/|$)/, /^\/tickets(\/|$)/, /^\/equipo(\/|$)/];
/** Paths where a request counts as activity: the staff paths and the account pages. */
const ACTIVITY_PATHS = [...STAFF_PATHS, /^\/cuenta(\/|$)/];

export async function proxy(request: NextRequest) {
  let response = NextResponse.next({ request });
  const { url, anonKey } = supabasePublicEnv();
  const supabase = createServerClient(url, anonKey, {
    cookieOptions: SESSION_COOKIE_OPTIONS,
    cookies: {
      getAll: () => request.cookies.getAll(),
      setAll: (list, headers) => {
        for (const { name, value } of list) request.cookies.set(name, value);
        response = NextResponse.next({ request });
        for (const { name, value, options } of list) response.cookies.set(name, value, options);
        for (const [key, value] of Object.entries(headers ?? {})) response.headers.set(key, value);
      },
    },
  });

  const { data } = await supabase.auth.getUser();
  const path = request.nextUrl.pathname;
  if (data.user && ACTIVITY_PATHS.some((p) => p.test(path))) touchSessionLimit(request, response, data.user.id);
  const target = !data.user && STAFF_PATHS.some((p) => p.test(path)) ? "/login" : path === "/" ? "/inbox" : null;
  if (!target) return response;
  const redirect = NextResponse.redirect(new URL(target, request.url));
  for (const cookie of response.cookies.getAll()) redirect.cookies.set(cookie);
  return redirect;
}

/**
 * Re-signs this user's session-limit cookie with lastAt = now when it reads
 * ok; otherwise leaves it (the page decides). Never throws: without the
 * secret nothing is re-signed and the page refuses the session.
 */
function touchSessionLimit(request: NextRequest, response: NextResponse, userId: string): void {
  try {
    const now = nowSeconds();
    const check = readSessionLimit(request.cookies.get(SESSION_COOKIE)?.value, userId, now);
    if (!check.ok) return;
    response.cookies.set(SESSION_COOKIE, signSessionLimit({ userId, loginAt: check.loginAt, lastAt: now }), {
      ...SESSION_COOKIE_ATTRIBUTES,
    });
  } catch {
    // Left as it is; the page's check decides.
  }
}

export const config = {
  // Staff routes, the login page, the account pages (/cuenta: the two-factor
  // step; no redirect, as some are for signed-out visitors) and the root. Not
  // the intake API, the case page or static files.
  matcher: ["/", "/login", "/inbox/:path*", "/tickets/:path*", "/equipo/:path*", "/cuenta/:path*"],
};
