// Refreshes the Supabase session cookie and sends signed-out visitors of staff
// routes to /login. A convenience only (SEC-NEXT-005): every staff page checks
// is_staff() where it loads data, every staff action checks it again, and RLS
// limits what any session reads.
import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { SESSION_COOKIE_OPTIONS, supabasePublicEnv } from "@/server/supabase-config";

const STAFF_PATHS = [/^\/$/, /^\/inbox(\/|$)/, /^\/tickets(\/|$)/];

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
  const target = !data.user && STAFF_PATHS.some((p) => p.test(path)) ? "/login" : path === "/" ? "/inbox" : null;
  if (!target) return response;
  const redirect = NextResponse.redirect(new URL(target, request.url));
  for (const cookie of response.cookies.getAll()) redirect.cookies.set(cookie);
  return redirect;
}

export const config = {
  // Staff routes, the login page, the account pages (/cuenta: the two-factor
  // step; only the session refresh, as some are for signed-out visitors) and
  // the root. Not the intake API, the case page or static files.
  matcher: ["/", "/login", "/inbox/:path*", "/tickets/:path*", "/cuenta/:path*"],
};
